"""Frente A (lote): sanções CEIS/CNEP, dívida PGFN e sinais OSM — sem chave paga.

Telefone/e-mail/MX já saem da Receita no pipeline base (A3–A4). Aqui só o que
depende de listas públicas externas e de consulta leve ao Overpass.
"""

from __future__ import annotations

import io
import json
import time
import zipfile
from pathlib import Path

import pandas as pd
import requests

from .esquema import normalizar

UA = "InfoTechBI-GeoMarketBot/0.1 (+https://geomarket; enriquecimento@infotech)"
CEIS = "https://portaldatransparencia.gov.br/download-de-dados/ceis"
CNEP = "https://portaldatransparencia.gov.br/download-de-dados/cnep"
# PGFN publica CSVs grandes; a URL muda. Preferimos um arquivo local já baixado.
PGFN_DIR = "pgfn"


def sancao_e_divida(pasta: Path, cnpjs: pd.Series, sessao: requests.Session | None = None) -> pd.DataFrame:
    """Marca CNPJs presentes no CEIS/CNEP e, se houver CSV da PGFN em disco, na dívida ativa."""
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    alvos = set(cnpjs.astype(str).str.replace(r"\D", "", regex=True).str.zfill(14))
    sanc = _cnpjs_transparencia(s, pasta / "ceis-cnep", CEIS) | _cnpjs_transparencia(s, pasta / "ceis-cnep", CNEP)
    div = _cnpjs_pgfn(pasta / PGFN_DIR)
    linhas = []
    for c in alvos:
        if c not in sanc and c not in div:
            continue
        linhas.append({"cnpj": c, "site": None, "sancao": c in sanc, "divida": c in div, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None})
    return normalizar(pd.DataFrame(linhas))


def _cnpjs_transparencia(s: requests.Session, cache: Path, base: str) -> set[str]:
    cache.mkdir(parents=True, exist_ok=True)
    # Tenta o mês corrente e os dois anteriores (publicação atrasa).
    hoje = pd.Timestamp.now(tz="America/Sao_Paulo")
    achados: set[str] = set()
    for dias in range(0, 90, 1):
        d = (hoje - pd.Timedelta(days=dias)).strftime("%Y%m%d")
        destino = cache / f"{base.rstrip('/').split('/')[-1]}-{d}.csv"
        if not destino.exists():
            url = f"{base}/{d}"
            try:
                r = s.get(url, timeout=60)
            except requests.RequestException:
                continue
            if r.status_code != 200 or len(r.content) < 100:
                continue
            if r.content[:2] == b"PK":
                with zipfile.ZipFile(io.BytesIO(r.content)) as z:
                    nome = next((n for n in z.namelist() if n.lower().endswith(".csv")), None)
                    if not nome:
                        continue
                    destino.write_bytes(z.read(nome))
            else:
                destino.write_bytes(r.content)
        try:
            df = pd.read_csv(destino, sep=";", dtype=str, encoding="latin-1", on_bad_lines="skip")
        except Exception:
            continue
        col = next((c for c in df.columns if "cnpj" in c.lower() or "cpf" in c.lower()), None)
        if not col:
            continue
        achados |= set(df[col].astype(str).str.replace(r"\D", "", regex=True).str.zfill(14))
        break
    return {c for c in achados if len(c) == 14}


def _cnpjs_pgfn(pasta: Path) -> set[str]:
    if not pasta.exists():
        return set()
    out: set[str] = set()
    for arq in pasta.glob("*.csv"):
        try:
            df = pd.read_csv(arq, sep=";", dtype=str, encoding="latin-1", on_bad_lines="skip", nrows=2_000_000)
        except Exception:
            continue
        col = next((c for c in df.columns if "cnpj" in c.lower()), None)
        if col:
            out |= set(df[col].astype(str).str.replace(r"\D", "", regex=True).str.zfill(14))
    return {c for c in out if len(c) == 14}


def osm_comida(bbox: tuple[float, float, float, float], limite: int = 200, sessao: requests.Session | None = None) -> pd.DataFrame:
    """Amostra OSM (restaurante/café) na caixa — só agregados para cruzar depois por nome/local."""
    s = sessao or requests.Session()
    s.headers.setdefault("User-Agent", UA)
    south, west, north, east = bbox
    query = f"""
    [out:json][timeout:60];
    (
      node["amenity"~"restaurant|cafe|fast_food|bar"]({south},{west},{north},{east});
      way["amenity"~"restaurant|cafe|fast_food|bar"]({south},{west},{north},{east});
    );
    out center {limite};
    """
    r = s.post("https://overpass-api.de/api/interpreter", data={"data": query}, timeout=90)
    r.raise_for_status()
    elems = r.json().get("elements", [])
    linhas = []
    for e in elems[:limite]:
        tags = e.get("tags") or {}
        site = tags.get("website") or tags.get("contact:website")
        extra = {k: tags[k] for k in ("cuisine", "opening_hours", "phone") if tags.get(k)}
        if tags.get("name"):
            extra["nome_osm"] = tags["name"]
        linhas.append(
            {
                "cnpj": None,
                "site": site,
                "sancao": False,
                "divida": False,
                "nota_faixa": 0,
                "redes": bool(tags.get("contact:instagram") or tags.get("instagram")),
                "cardapio": False,
                "extra": json.dumps(extra, ensure_ascii=False) if extra else None,
                "_osm_id": e.get("id"),
            }
        )
    time.sleep(1.5)  # respeito ao Overpass
    return pd.DataFrame(linhas)
