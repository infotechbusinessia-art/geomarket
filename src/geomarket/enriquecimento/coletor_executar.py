"""Execução do coletor piloto no GitHub Actions (repositório público; dados só na release privada, cifrados).

Uso: python -m geomarket.enriquecimento.coletor_executar --uf AC --shard 0 --shards 1 --limite 50 --concorrencia 4

Estado cifrado (release privada "enriquecimento"):
  coletor-estado-<UF>-s<shard>.aes   visitados por domínio + resultados completos do shard
  coletor-metricas.aes              métricas agregadas de cada execução (relatório do fim do piloto)
  escritas-d1-coleta.aes            contador do teto diário de escritas no D1 (compartilhado com o geocodificador)

Log público: só contadores agregados.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
import requests

from geomarket.enriquecimento import coletor_piloto as cp
from geomarket.enriquecimento import de_privado
from geomarket.enriquecimento.deposito import Deposito, ETIQUETA

FUSO = ZoneInfo("America/Sao_Paulo")
METRICAS = "coletor-metricas.aes"
TETO_DIA = 2000
LOTE_MAX = 200  # 10% do teto diário de 2.000
HORA_MINIMA_BRT = 21


def dia_da_cota(ts: float | None = None) -> str:
    """O dia da cota do D1 vira às 00:00 UTC = 21:00 BRT."""
    t = datetime.fromtimestamp(time.time() if ts is None else ts, tz=ZoneInfo("UTC"))
    return t.strftime("%Y-%m-%d")


def ler_json_cifrado(dep: Deposito, nome: str, contexto: str) -> Any:
    if nome not in dep.r.arquivos:
        return None
    return json.loads(dep._abrir(nome, contexto))


def gravar_json_cifrado(dep: Deposito, nome: str, contexto: str, obj: Any) -> None:
    from geomarket.enriquecimento.geocodificar import _gravar_seguro

    _gravar_seguro(dep, nome, de_privado.cifrar_bytes(json.dumps(obj, ensure_ascii=False).encode(), dep.chave, contexto))


def reservar_escritas(dep: Deposito, origem: str, pedidas: int, *, agora_brt: datetime | None = None) -> dict[str, Any]:
    """Teto de 2.000 escritas/dia no D1 somando geocodificador e coletor, no máximo 10% por lote.

    Devolve quantas linhas podem ser escritas agora (0 = parar). Registra a parada no próprio contador cifrado;
    quem escreve no D1 registra também em admin_auditoria.
    """
    agora_brt = agora_brt or datetime.now(FUSO)
    estado = ler_json_cifrado(dep, "escritas-d1-coleta.aes", "coleta/escritas") or {}
    dia = dia_da_cota(agora_brt.timestamp())
    if estado.get("dia") != dia:
        estado = {"dia": dia, "total": 0, "por_origem": {}, "paradas": []}
    if agora_brt.hour < HORA_MINIMA_BRT:
        return {"permitidas": 0, "motivo": "antes_das_21h_brt", "estado": estado}
    restante = max(0, TETO_DIA - int(estado.get("total") or 0))
    permitidas = max(0, min(int(pedidas), restante, LOTE_MAX))
    if permitidas == 0 and pedidas > 0:
        estado.setdefault("paradas", []).append({"em": int(agora_brt.timestamp()), "origem": origem, "motivo": "teto_2000_dia"})
    estado["total"] = int(estado.get("total") or 0) + permitidas
    estado.setdefault("por_origem", {})[origem] = int(estado["por_origem"].get(origem, 0)) + permitidas
    gravar_json_cifrado(dep, "escritas-d1-coleta.aes", "coleta/escritas", estado)
    return {"permitidas": permitidas, "motivo": None if permitidas else "teto_2000_dia", "estado": estado}


def enviar_sinais_d1(dep: Deposito, resultados: list[dict[str, Any]], origem: str = "coletor") -> dict[str, Any]:
    """Manda ao D1 só flags agregados (tem site / tem cardápio), em lotes, dentro do teto. Desligado no piloto."""
    api = os.environ.get("GEOMARKET_API_URL", "").strip().rstrip("/")
    tok = os.environ.get("ROBO_TOKEN", "").strip()
    if not api or not tok:
        return {"enviados": 0, "motivo": "sem_api"}
    pend = [r for r in resultados if r.get("site")]
    enviados = 0
    motivo = None
    while pend:
        lote = pend[:LOTE_MAX]
        res = reservar_escritas(dep, origem, len(lote))
        n = int(res["permitidas"])
        if n <= 0:
            motivo = res["motivo"]
            try:  # registra a parada em admin_auditoria pelo endpoint dos robôs
                requests.post(f"{api}/api/robos/escritas", headers={"Authorization": f"Bearer {tok}"},
                              json={"origem": origem, "evento": "parada", "motivo": motivo}, timeout=20)
            except requests.RequestException:
                pass
            break
        lote = lote[:n]
        corpo = {"empresas": [{"cnpj": r["cnpj"], "site": r["site"], **({"cardapio_url": r["cardapio_url"]} if r.get("cardapio_url") else {})} for r in lote]}
        try:
            resp = requests.post(f"{api}/api/robos/enriquecimento", headers={"Authorization": f"Bearer {tok}"}, json=corpo, timeout=60)
            if not resp.ok:
                motivo = f"http_{resp.status_code}"
                break
        except requests.RequestException as e:
            motivo = type(e).__name__
            break
        enviados += len(lote)
        pend = pend[len(lote):]
    return {"enviados": enviados, "motivo": motivo}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--uf", default="AC")
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--shards", type=int, default=1)
    ap.add_argument("--limite", type=int, default=50)
    ap.add_argument("--concorrencia", type=int, default=cp.CONCORRENCIA_PILOTO)
    ap.add_argument("--versao", default=os.environ.get("GEOMARKET_MES") or "2026-11")
    ap.add_argument("--privado-dir", default="", help="pasta local (teste), sem release")
    ap.add_argument("--gravar-d1", action="store_true", help="manda flags ao D1 (desligado no piloto)")
    ap.add_argument("--ignorar-fim-piloto", action="store_true")
    a = ap.parse_args(argv)
    uf = a.uf.strip().upper()
    # Limite rígido no código: no máximo 1 shard (etapa 1 e etapa 2). Mais shards exigem nova aprovação.
    shards = cp.SHARDS_MAX
    if a.shards > cp.SHARDS_MAX:
        print(json.dumps({"aviso": "shards_limitado_a_1", "pedido": a.shards}))
    shard = 0
    limite = max(1, min(int(a.limite), 600))
    chave = de_privado.chave_de_env()
    t0 = time.time()

    from geomarket.publicar import Release

    dep: Deposito | None = None
    if not a.privado_dir:
        repo = os.environ.get("GEOMARKET_REPO_DADOS", "").strip()
        tok = (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip()
        rel = Release(repo, tok, ETIQUETA)
        rel.exigir_privado()
        if not rel.abrir(criar=False):
            raise SystemExit("release enriquecimento ausente")
        dep = Deposito(rel, chave)

    nome_estado = f"coletor-estado-{uf}-s{shard}.aes"
    estado = (ler_json_cifrado(dep, nome_estado, f"coleta/{nome_estado}") if dep else None) or {"visitados": {}, "resultados": {}}
    # Métricas por shard: dois shards em paralelo nunca sobrescrevem o arquivo um do outro.
    nome_metricas = f"coletor-metricas-{uf}-s{shard}.aes"
    metricas_hist = (ler_json_cifrado(dep, nome_metricas, f"coleta/{nome_metricas}") if dep else None) or {"execucoes": []}
    piloto = (ler_json_cifrado(dep, "coletor-piloto.aes", "coleta/piloto") if dep else None) or {}
    agora = time.time()
    if not piloto.get("piloto_inicio"):
        piloto["piloto_inicio"] = int(agora)
        if dep is not None and shard == 0:
            gravar_json_cifrado(dep, "coletor-piloto.aes", "coleta/piloto", piloto)
    # Etapa 1 começa na primeira execução com esta versão (concorrência 20) e dura 3 dias.
    if not piloto.get("etapa1_inicio"):
        piloto["etapa1_inicio"] = int(agora)
        if dep is not None:
            gravar_json_cifrado(dep, "coletor-piloto.aes", "coleta/piloto", piloto)
    etapa1_inicio = int(piloto["etapa1_inicio"])
    fim_piloto = etapa1_inicio + cp.ETAPA1_DIAS * 86400

    with tempfile.TemporaryDirectory() as t:
        if a.privado_dir:
            b, i = Path(a.privado_dir) / f"privado-{uf}.bin", Path(a.privado_dir) / f"privado-{uf}.indice"
        else:
            rel_d = Release(os.environ.get("GEOMARKET_REPO_DADOS", "").strip(),
                            (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip(), f"dados-{a.versao}")
            if not rel_d.abrir(criar=False):
                raise SystemExit("release de dados ausente")
            b, i = Path(t) / f"privado-{uf}.bin", Path(t) / f"privado-{uf}.indice"
            rel_d.trazer(b.name, b)
            rel_d.trazer(i.name, i)
        base = de_privado.ler_uf(b, i, versao=a.versao, uf=uf, chave=chave)
    eleg = cp.elegiveis(base)
    del base
    # Lista de exclusão versionada no repositório, lida no início de cada execução.
    optout = cp.ler_lista_dominios(cp.ARQ_OPTOUT)
    reclamacoes = len(cp.ler_lista_dominios(cp.ARQ_RECLAMACOES))
    if optout and len(eleg):
        eleg = eleg[[d not in optout for d in eleg["dominio"]]].reset_index(drop=True)
    alvos = cp.selecionar_dominios(eleg, estado["visitados"], limite=limite, shard=shard, shards=shards, agora=agora)
    resultados, m = cp.coletar_concorrente(alvos, concorrencia=cp.CONCORRENCIA_ETAPA, prazo_s=cp.PRAZO_COLETA_S)  # único parâmetro: cp.CONCORRENCIA_ETAPA
    for r in resultados:
        estado["visitados"][r.dominio] = int(agora)
        if r.dados:
            estado["resultados"][r.cnpj] = r.dados
        else:
            estado.setdefault("falhas", {})[r.dominio] = {"situacao": r.situacao, "motivo": r.motivo, "em": int(agora)}
    registro = {"em": int(agora), "uf": uf, "shard": shard, "shards": shards, "limite": limite,
                "optout_dominios": len(optout), "reclamacoes": reclamacoes,
                "elegiveis_cnpj": int(len(eleg)), "elegiveis_dominios": int(eleg["dominio"].nunique()) if len(eleg) else 0,
                "execucao": os.environ.get("GITHUB_RUN_ID", "local"), **m, "d1_enviados": 0}
    if a.gravar_d1 and dep is not None:
        env = enviar_sinais_d1(dep, [r.dados for r in resultados if r.dados])
        registro["d1_enviados"] = env["enviados"]
        registro["d1_motivo"] = env["motivo"]
    if dep is not None:
        gravar_json_cifrado(dep, nome_estado, f"coleta/{nome_estado}", estado)
        metricas_hist["execucoes"] = (metricas_hist.get("execucoes") or [])[-2000:] + [registro]
        metricas_hist["piloto_fim"] = fim_piloto
        avaliacao = cp.avaliar_etapa1(metricas_hist["execucoes"], inicio=etapa1_inicio, agora=agora, reclamacoes=reclamacoes)
        metricas_hist["etapa1"] = avaliacao
        registro["etapa1"] = avaliacao
        gravar_json_cifrado(dep, nome_metricas, f"coleta/{nome_metricas}", metricas_hist)
    if "etapa1" not in registro:
        registro["etapa1"] = cp.avaliar_etapa1([registro], inicio=etapa1_inicio, agora=agora, reclamacoes=reclamacoes)
    registro["segundos_job"] = round(time.time() - t0, 1)
    registro["piloto_fim"] = fim_piloto
    print(cp.metricas_publicas(registro), flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"erro": type(e).__name__}), file=sys.stderr)
        raise SystemExit(1)
