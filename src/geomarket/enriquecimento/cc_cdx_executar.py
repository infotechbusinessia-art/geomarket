"""Execução no GitHub Actions: descoberta CNPJ -> domínio via índice CDX do Common Crawl (2x por dia).

Estado e resultado cifrados na release privada "enriquecimento":
  cc-cdx-estado.aes      próximo bloco, domínios já lidos, vínculos confirmados (cnpj, dominio, url, data, confirmado_por)
  cc-cdx-metricas.aes    métricas agregadas por execução
Log público: só contadores.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from geomarket.enriquecimento import cc_cdx as cc
from geomarket.enriquecimento import coletor_piloto as cp
from geomarket.enriquecimento import de_privado
from geomarket.enriquecimento.coletor_executar import gravar_json_cifrado, ler_json_cifrado
from geomarket.enriquecimento.deposito import Deposito, ETIQUETA

CRAWL = os.environ.get("CC_CRAWL", "CC-MAIN-2026-51")
PRAZO_S = 540.0  # 9 min: folga dentro do timeout de 12 min
BLOCOS_POR_EXECUCAO = 12
PAGINAS_POR_BLOCO = 40
UFS = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split()
ESTADO = "cc-cdx-estado.aes"
METRICAS = "cc-cdx-metricas.aes"


def carregar_base(versao: str, chave: bytes, pasta: Path) -> dict[str, dict[str, Any]]:
    from geomarket.publicar import Release

    rel = Release(os.environ.get("GEOMARKET_REPO_DADOS", "").strip(),
                  (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip(), f"dados-{versao}")
    if not rel.abrir(criar=False):
        raise SystemExit("release de dados ausente")
    base: dict[str, dict[str, Any]] = {}
    for uf in UFS:
        b, i = pasta / f"privado-{uf}.bin", pasta / f"privado-{uf}.indice"
        try:
            rel.trazer(b.name, b)
            rel.trazer(i.name, i)
        except Exception:  # noqa: BLE001
            continue
        df = de_privado.ler_uf(b, i, versao=versao, uf=uf, chave=chave)
        mei = cp._mei(df)
        for r, m in zip(df.itertuples(index=False), mei):
            base[str(r.cnpj)] = {
                "pj": (not bool(r.pn)) and not bool(m),
                "razao": r.razao if isinstance(r.razao, str) else None,
                "fantasia": r.fantasia if isinstance(r.fantasia, str) else None,
                "email": r.email if isinstance(r.email, str) else None,
                "email_tipo": r.email_tipo if isinstance(r.email_tipo, str) else None,
            }
        del df
        b.unlink(missing_ok=True)
        i.unlink(missing_ok=True)
    return base


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--versao", default=os.environ.get("GEOMARKET_MES") or "2026-11")
    ap.add_argument("--prazo", type=float, default=PRAZO_S)
    a = ap.parse_args(argv)
    t0 = time.monotonic()
    chave = de_privado.chave_de_env()
    from geomarket.publicar import Release

    rel = Release(os.environ.get("GEOMARKET_REPO_DADOS", "").strip(),
                  (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip(), ETIQUETA)
    rel.exigir_privado()
    if not rel.abrir(criar=False):
        raise SystemExit("release enriquecimento ausente")
    dep = Deposito(rel, chave)
    estado = ler_json_cifrado(dep, ESTADO, "cc-cdx/estado") or {"proximo_bloco": 0, "dominios_lidos": [], "vinculos": {}}
    hist = ler_json_cifrado(dep, METRICAS, "cc-cdx/metricas") or {"execucoes": []}

    with tempfile.TemporaryDirectory() as t:
        base = carregar_base(a.versao, chave, Path(t))
    t_base = time.monotonic() - t0

    cli = cc.ClienteEducado()
    st = {"blocos": 0, "capturas_br": 0, "paginas_baixadas": 0, "paginas_com_cnpj": 0, "cnpjs_achados": 0,
          "na_base": 0, "pj_nao_mei": 0, "confirmados": 0, "confirmados_nome": 0, "confirmados_email": 0,
          "nao_confirmados_descartados": 0, "novos_vinculos": 0}
    parou = None
    lidos = set(estado.get("dominios_lidos") or [])
    vinculos: dict[str, Any] = estado.get("vinculos") or {}
    try:
        idx = cli.get(f"{cc.BASE}/cc-index/collections/{CRAWL}/indexes/cluster.idx").decode("utf-8", errors="replace")
        blocos = cc.blocos_br(idx)
        pos = int(estado.get("proximo_bloco") or 0) % max(1, len(blocos))
        while st["blocos"] < BLOCOS_POR_EXECUCAO and time.monotonic() - t0 < a.prazo:
            arq, off, tam = blocos[pos]
            pos = (pos + 1) % len(blocos)
            capturas = cc.ler_bloco_cdx(cli.get(f"{cc.BASE}/cc-index/collections/{CRAWL}/indexes/{arq}", (off, off + tam - 1)))
            st["blocos"] += 1
            st["capturas_br"] += len(capturas)
            paginas = cc.escolher_paginas(capturas, lidos, PAGINAS_POR_BLOCO)
            for j in paginas:
                if time.monotonic() - t0 > a.prazo:
                    break
                o, n = int(j["offset"]), int(j["length"])
                try:
                    bruto = cli.get(f"{cc.BASE}/{j['filename']}", (o, o + n - 1))
                    texto = cc.texto_do_warc(bruto)
                except cc.ParadaLimite:
                    raise
                except Exception:  # noqa: BLE001  sem retry
                    lidos.add(j["dominio"])
                    continue
                del bruto
                lidos.add(j["dominio"])
                st["paginas_baixadas"] += 1
                cnpjs = cc.cnpjs_da_pagina(texto)
                del texto
                if cnpjs:
                    st["paginas_com_cnpj"] += 1
                for c in cnpjs:
                    st["cnpjs_achados"] += 1
                    b = base.get(c)
                    if not b:
                        continue
                    st["na_base"] += 1
                    if not b["pj"] or cc.eh_gov_edu(j["dominio"]):
                        continue
                    st["pj_nao_mei"] += 1
                    conf = cc.confirmar(j["dominio"], b["razao"], b["fantasia"], b["email"], b["email_tipo"])
                    if not conf:
                        st["nao_confirmados_descartados"] += 1
                        continue
                    st["confirmados"] += 1
                    st["confirmados_" + conf] += 1
                    k = f"{c}|{j['dominio']}"
                    if k not in vinculos:
                        vinculos[k] = {"cnpj": c, "dominio": j["dominio"], "url": j["url"][:300],
                                       "data": str(j.get("timestamp", ""))[:8], "confirmado_por": conf}
                        st["novos_vinculos"] += 1
        estado["proximo_bloco"] = pos
    except cc.ParadaLimite as e:
        parou = str(e)
    except Exception as e:  # noqa: BLE001
        parou = type(e).__name__

    estado["dominios_lidos"] = sorted(lidos)[-400000:]
    estado["vinculos"] = vinculos
    reg = {"em": int(time.time()), "execucao": os.environ.get("GITHUB_RUN_ID", "local"), "crawl": CRAWL, **st,
           "vinculos_total": len(vinculos), "dominios_lidos_total": len(lidos), "downloads": cli.baixados,
           "mb_baixados": round(cli.bytes / 1e6, 1), "segundos_base": round(t_base, 1),
           "segundos": round(time.monotonic() - t0, 1), "parou": parou,
           "taxa_confirmacao": round(st["confirmados"] / st["pj_nao_mei"], 3) if st["pj_nao_mei"] else None}
    gravar_json_cifrado(dep, ESTADO, "cc-cdx/estado", estado)
    hist["execucoes"] = (hist.get("execucoes") or [])[-500:] + [reg]
    gravar_json_cifrado(dep, METRICAS, "cc-cdx/metricas", hist)
    print(json.dumps(reg, ensure_ascii=False, sort_keys=True), flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"erro": type(e).__name__}), file=sys.stderr)
        raise SystemExit(1)
