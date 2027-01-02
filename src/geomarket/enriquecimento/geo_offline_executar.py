"""Geocodificador offline CNEFE + OSM, ativado por UF só com amostra aprovada em validacao_osm.json.

Só entram melhorias de fonte osm_endereco (nível 1) de PJ. Natureza 2135 nunca muda por este caminho.
O resultado completo fica cifrado na release privada. O envio ao D1 é opcional (--gravar-d1) e só acontece
depois das 21h BRT, em lotes de até 200, dentro do teto de 2.000 escritas/dia somando coletor e geocodificador.
SP é repartido em vários dias (no máximo 1.000 linhas por dia).

Log público: só contadores.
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
from zoneinfo import ZoneInfo

import pandas as pd
import requests

from geomarket.enriquecimento import cnefe, de_privado, osm_geo
from geomarket.enriquecimento.coletor_executar import dia_da_cota, gravar_json_cifrado, ler_json_cifrado, reservar_escritas
from geomarket.enriquecimento.deposito import Deposito, ETIQUETA

FUSO = ZoneInfo("America/Sao_Paulo")
VALIDACAO = Path(__file__).resolve().parents[1] / "validacao_osm.json"
SP_MAX_DIA = 1000
LOTE = 200


def uf_aprovada(uf: str, arquivo: Path = VALIDACAO) -> dict | None:
    try:
        v = json.loads(arquivo.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    r = (v.get("ufs") or {}).get(uf)
    if not isinstance(r, dict) or r.get("aprovada") is not True or r.get("uf") != uf:
        return None
    n, erros = r.get("amostra"), r.get("erros_claros")
    if type(n) is not int or type(erros) is not int or n < 50 or erros * 100 > 2 * n:
        return None
    return r


def melhorias(base: pd.DataFrame, geo: pd.DataFrame, fontes: list[str]) -> pd.DataFrame:
    b = base[["cnpj", "pn", "nivel", "lat", "lon"]].copy()
    b["cnpj"] = b["cnpj"].astype(str)
    g = geo.copy()
    g["cnpj"] = g["cnpj"].astype(str)
    m = b.merge(g, on="cnpj", suffixes=("_base", ""))
    ok = m["fonte"].isin(fontes) & (~m["pn"].fillna(False).astype(bool)) & (m["nivel"] < m["nivel_base"]) & m["lat"].notna()
    ok &= m["nivel"] >= 1
    return m[ok][["cnpj", "lat", "lon", "nivel", "precisao", "fonte"]].reset_index(drop=True)


def enviar_d1(dep: Deposito, uf: str, df: pd.DataFrame, pn_nunca: bool = True) -> dict:
    api = os.environ.get("GEOMARKET_API_URL", "").strip().rstrip("/")
    tok = os.environ.get("ROBO_TOKEN", "").strip()
    if not api or not tok:
        return {"enviados": 0, "motivo": "sem_api"}
    enviados, motivo = 0, None
    pend = df.to_dict("records")
    while pend:
        lote = pend[:LOTE]
        res = reservar_escritas(dep, "geocodificador", len(lote))
        n = int(res["permitidas"])
        if n <= 0:
            motivo = res["motivo"]
            break
        lote = lote[:n]
        itens = [{"cnpj": r["cnpj"], "uf": uf, "lat": float(r["lat"]), "lon": float(r["lon"]), "nivel": int(r["nivel"]),
                  "precisao": r["precisao"], "fonte": "osm_endereco", "pn": False} for r in lote]
        try:
            resp = requests.post(f"{api}/api/robos/geo", headers={"Authorization": f"Bearer {tok}"}, json={"itens": itens}, timeout=60)
            if resp.status_code == 429:
                motivo = "teto_2000_dia"
                break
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
    ap.add_argument("--versao", default=os.environ.get("GEOMARKET_MES") or "2026-11")
    ap.add_argument("--trabalho", default="")
    ap.add_argument("--gravar-d1", action="store_true")
    ap.add_argument("--privado-dir", default="")
    ap.add_argument("--cnefe", default="")
    ap.add_argument("--pbf", default="")
    a = ap.parse_args(argv)
    uf = a.uf.strip().upper()
    t0 = time.time()
    val = uf_aprovada(uf)
    if val is None:
        print(json.dumps({"uf": uf, "parou_por": "uf_sem_amostra_aprovada"}))
        return 0
    fontes = list(val.get("fontes_aceitas") or ["osm_endereco"])
    chave = de_privado.chave_de_env()
    trab = Path(a.trabalho or tempfile.mkdtemp())
    trab.mkdir(parents=True, exist_ok=True)

    from geomarket.publicar import Release

    dep = None
    if a.privado_dir:
        b, i = Path(a.privado_dir) / f"privado-{uf}.bin", Path(a.privado_dir) / f"privado-{uf}.indice"
    else:
        repo = os.environ.get("GEOMARKET_REPO_DADOS", "").strip()
        tok = (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip()
        rel = Release(repo, tok, ETIQUETA)
        rel.exigir_privado()
        if not rel.abrir(criar=False):
            raise SystemExit("release enriquecimento ausente")
        dep = Deposito(rel, chave)
        rd = Release(repo, tok, f"dados-{a.versao}")
        if not rd.abrir(criar=False):
            raise SystemExit("release de dados ausente")
        b, i = trab / f"privado-{uf}.bin", trab / f"privado-{uf}.indice"
        rd.trazer(b.name, b)
        rd.trazer(i.name, i)
    base = de_privado.ler_uf(b, i, versao=a.versao, uf=uf, chave=chave)

    def _do_cache(nome: str, destino: Path) -> bool:
        """Índices públicos (CNEFE/OSM) guardados cifrados na release privada, para não depender de download externo."""
        if dep is None or f"{nome}.aes" not in dep.r.arquivos:
            return False
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_bytes(dep._abrir(f"{nome}.aes", f"geooffline/{nome}.aes"))
        return True

    cnefe_pq = Path(a.cnefe) if a.cnefe else trab / f"cnefe_{uf}.parquet"
    if not cnefe_pq.exists():
        _do_cache(f"cnefe_{uf}.parquet", cnefe_pq)
    if not cnefe_pq.exists():
        # CNEFE 2022 da UF, download público do IBGE.
        z = trab / f"cnefe_{uf}.zip"
        from geomarket import fontes as fontes_ibge
        url = f"{fontes_ibge._CNEFE}/UF/{fontes_ibge.UFS[uf]}_{uf}.zip"
        with requests.get(url, stream=True, timeout=600) as r:
            r.raise_for_status()
            with z.open("wb") as f:
                for ch in r.iter_content(1 << 20):
                    f.write(ch)
        cnefe.preparar_cnefe(cnefe.conectar("4GB"), z, cnefe_pq, trabalho=trab)

    osm_dir = trab / "osm"
    end_pq, rua_pq = osm_dir / f"osm_enderecos_{uf}.parquet", osm_dir / f"osm_ruas_{uf}.parquet"
    if not end_pq.exists():
        _do_cache(f"osm_enderecos_{uf}.parquet", end_pq)
        _do_cache(f"osm_ruas_{uf}.parquet", rua_pq)
    if not end_pq.exists():
        pbf = Path(a.pbf) if a.pbf else trab / "regiao.osm.pbf"
        if not pbf.exists():
            with requests.get(osm_geo.url_geofabrik_uf(uf), stream=True, timeout=900) as r:
                r.raise_for_status()
                with pbf.open("wb") as f:
                    for ch in r.iter_content(1 << 20):
                        f.write(ch)
        osm_geo.extrair_osm_uf(pbf, uf, osm_dir)

    con = cnefe.conectar("6GB")
    geo = osm_geo.geocodificar_cascata(con, base, cnefe_parquet=cnefe_pq, osm_enderecos_parquet=end_pq, osm_ruas_parquet=rua_pq)
    mel = melhorias(base, geo, fontes)
    nome = f"geo-offline-{uf}.parquet.aes"
    estado_nome = f"geo-offline-estado-{uf}.json.aes"
    estado = (ler_json_cifrado(dep, estado_nome, f"geooffline/{estado_nome}") if dep else None) or {"enviados": [], "execucoes": []}
    ja = set(estado.get("enviados") or [])
    pend = mel[~mel["cnpj"].isin(ja)]
    envio = {"enviados": 0, "motivo": "d1_desligado"}
    if a.gravar_d1 and dep is not None:
        limite_dia = SP_MAX_DIA if uf == "SP" else 2000
        hoje = dia_da_cota()
        if estado.get("dia_envio") != hoje:
            estado["dia_envio"], estado["enviados_dia"] = hoje, 0
        cabe = max(0, limite_dia - int(estado.get("enviados_dia") or 0))
        lote = pend.head(cabe)
        envio = enviar_d1(dep, uf, lote) if len(lote) else {"enviados": 0, "motivo": "limite_do_dia"}
        estado["enviados_dia"] = int(estado.get("enviados_dia") or 0) + envio["enviados"]
        estado["enviados"] = sorted(ja | set(lote["cnpj"].astype(str).head(envio["enviados"])))
    resumo = {
        "uf": uf, "empresas": int(len(base)), "melhorias": int(len(mel)), "pendentes_d1": int(len(pend)) - int(envio["enviados"]),
        "fontes_aceitas": fontes, "d1_enviados": envio["enviados"], "d1_motivo": envio["motivo"],
        "niveis": {str(k): int(v) for k, v in geo["nivel"].value_counts().sort_index().items()},
        "segundos": round(time.time() - t0, 1),
    }
    if dep is not None:
        buf = io.BytesIO()
        mel.to_parquet(buf, index=False)
        from geomarket.enriquecimento.geocodificar import _gravar_seguro
        _gravar_seguro(dep, nome, de_privado.cifrar_bytes(buf.getvalue(), chave, f"geooffline/{nome}"))
        estado["execucoes"] = (estado.get("execucoes") or [])[-200:] + [{**resumo, "em": int(time.time())}]
        gravar_json_cifrado(dep, estado_nome, f"geooffline/{estado_nome}", estado)
    print(json.dumps(resumo, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"erro": type(e).__name__}), file=sys.stderr)
        raise SystemExit(1)
