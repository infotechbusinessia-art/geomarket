"""Geocodificação lenta e contínua via OSM Nominatim, respeitando estritamente a política pública.

Regras da política do Nominatim (https://operations.osmfoundation.org/policies/nominatim/):
  - Máximo 1 requisição por segundo (usamos >= 1,1s entre chamadas).
  - User-Agent identificável com projeto e e-mail de contato.
  - Cache permanente cifrado no repositório privado: o mesmo endereço nunca é consultado duas vezes.
  - Zero requisições paralelas; zero uso como autocomplete.
  - Parada imediata em HTTP 429/503 ou 3 erros seguidos de rede.
  - Natureza 2135 (empresário individual / pn=True) é pulada: a regra do produto limita sua
    localização ao bairro ou setor censitário, mesmo que geocodificada.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import pandas as pd
import requests

from geomarket import cnpj as _cnpj
from geomarket.fontes import UFS

from . import de_privado
from .deposito import Deposito, ETIQUETA

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
CONTATO_EMAIL = "infotech.business.ia@gmail.com"
USER_AGENT = f"InfoTechBIGeoMarket/1.0 (+https://github.com/infotechbusinessia-art/geomarket; contato: {CONTATO_EMAIL})"
INTERVALO_MIN_S = 1.1
TIMEOUT = (5, 15)
LIMITE_PADRAO = 250
LIMITE_MAX = 400
DIAS_RECONSULTA_NEGATIVO = 180
FALHAS_PARA_PARAR = 3
CACHE_ARQUIVO = "nominatim-cache.parquet.aes"
GEO_ATUAL_ARQUIVO = "geo-atual.parquet.aes"

# Caixa geográfica aproximada do Brasil para descartar resultados fora do país.
BR_LAT = (-34.0, 5.5)
BR_LON = (-74.5, -34.0)

PRECISAO_NOME = {
    0: "nao_localizado",
    1: "rooftop",
    2: "rua",
    3: "cep",
    4: "bairro",
    5: "municipio",
}

PRECISAO_ROTULO = {
    0: "Não localizado",
    1: "Endereço exato",
    2: "Na rua (aproximado)",
    3: "Aproximado pelo CEP",
    4: "Aproximado pelo bairro",
    5: "Só o município",
}

_TIPOS_EXATOS = frozenset({
    "house", "building", "apartments", "commercial", "retail", "industrial",
    "amenity", "shop", "office", "tourism", "leisure", "craft", "healthcare",
    "restaurant", "cafe", "fast_food", "supermarket", "bakery", "pharmacy",
})
_TIPOS_RUA = frozenset({
    "road", "street", "highway", "residential", "pedestrian", "path", "footway",
    "primary", "secondary", "tertiary", "unclassified", "service", "living_street",
})
_TIPOS_CEP = frozenset({"postcode", "postal_code"})
_TIPOS_BAIRRO = frozenset({"suburb", "neighbourhood", "quarter", "city_district", "borough", "hamlet"})

COLUNAS_CACHE = ["chave", "lat", "lon", "nivel", "precisao", "osm_tipo", "achou", "consultado_em"]
COLUNAS_GEO = ["cnpj", "uf", "lat", "lon", "nivel", "precisao", "fonte", "atualizado_em"]


def _norm(texto: Any) -> str:
    if texto is None or (isinstance(texto, float) and pd.isna(texto)):
        return ""
    s = unicodedata.normalize("NFKD", str(texto)).encode("ascii", "ignore").decode().upper()
    return re.sub(r"[^A-Z0-9]+", " ", s).strip()


def _cep_limpo(cep: Any) -> str:
    dig = re.sub(r"\D", "", str(cep or ""))
    return dig if len(dig) == 8 else ""


def chave_endereco(logradouro: Any, numero: Any, cep: Any, municipio: Any, uf: Any) -> str:
    """Chave determinística para o cache permanente de endereços."""
    partes = [
        _norm(logradouro),
        _norm(numero),
        _cep_limpo(cep),
        _norm(municipio),
        _norm(uf)[:2],
    ]
    base = "|".join(partes)
    return hashlib.sha256(base.encode("utf-8")).hexdigest()[:20]


def classificar_precisao(item: dict[str, Any], pediu_numero: bool = False) -> tuple[int, str]:
    """Mapeia o resultado do Nominatim para os níveis 1..5 do Geo Market."""
    addr = item.get("address") if isinstance(item.get("address"), dict) else {}
    addresstype = str(item.get("addresstype") or "").lower()
    osm_type = str(item.get("type") or "").lower()
    osm_class = str(item.get("class") or "").lower()
    tem_numero = bool(addr.get("house_number"))

    if addresstype in _TIPOS_EXATOS or osm_type in _TIPOS_EXATOS or osm_class in ("shop", "amenity", "office", "building"):
        if tem_numero or not pediu_numero or addresstype in ("house", "building"):
            return 1, PRECISAO_NOME[1]
        return 2, PRECISAO_NOME[2]
    if tem_numero:
        return 1, PRECISAO_NOME[1]
    if addresstype in _TIPOS_RUA or osm_type in _TIPOS_RUA or osm_class == "highway":
        return 2, PRECISAO_NOME[2]
    if addresstype in _TIPOS_CEP or osm_type in _TIPOS_CEP:
        return 3, PRECISAO_NOME[3]
    if addresstype in _TIPOS_BAIRRO or osm_type in _TIPOS_BAIRRO:
        return 4, PRECISAO_NOME[4]
    return 5, PRECISAO_NOME[5]


def coordenada_no_brasil(lat: float, lon: float) -> bool:
    return BR_LAT[0] <= lat <= BR_LAT[1] and BR_LON[0] <= lon <= BR_LON[1]


def ufs_rodizio_geo(n: int = 1, agora: datetime | None = None) -> list[str]:
    """Rodízio determinístico de UFs nos 4 slots diários (03/09/15/21 UTC)."""
    lista = list(UFS.keys())
    agora = agora or datetime.now(timezone.utc)
    doy = agora.timetuple().tm_yday
    slot = {3: 0, 9: 1, 15: 2, 21: 3}.get(agora.hour, agora.hour // 6 % 4)
    inicio = ((doy - 1) * 4 + slot) * n % len(lista)
    return [lista[(inicio + i) % len(lista)] for i in range(n)]


def cache_vazio() -> pd.DataFrame:
    return pd.DataFrame(columns=COLUNAS_CACHE)


def geo_vazio() -> pd.DataFrame:
    return pd.DataFrame(columns=COLUNAS_GEO)


def _cache_valido(linha: dict[str, Any], agora_ts: int) -> bool:
    if bool(linha.get("achou")):
        return True
    consultado = int(linha.get("consultado_em") or 0)
    return (agora_ts - consultado) < DIAS_RECONSULTA_NEGATIVO * 86400


def montar_query_nominatim(row: dict[str, Any]) -> dict[str, str] | None:
    """Monta busca estruturada para o Nominatim (mais precisa e leve que texto livre)."""
    logr = _norm(row.get("logradouro"))
    num = _norm(row.get("numero"))
    cep = _cep_limpo(row.get("cep"))
    mun = str(row.get("municipio_nome") or "").strip()
    uf = _norm(row.get("uf"))[:2]
    if not logr and not cep:
        return None
    params: dict[str, str] = {
        "format": "jsonv2",
        "addressdetails": "1",
        "limit": "1",
        "countrycodes": "br",
        "country": "Brazil",
        "email": CONTATO_EMAIL,
    }
    if logr:
        params["street"] = f"{num} {logr}".strip() if num and num not in ("SN", "S N", "0") else logr
    if mun:
        params["city"] = mun
    if uf:
        params["state"] = uf
    if cep:
        params["postalcode"] = f"{cep[:5]}-{cep[5:]}"
    return params


def consultar_nominatim(
    params: dict[str, str],
    *,
    sessao: requests.Session | None = None,
    pediu_numero: bool = False,
) -> tuple[dict[str, Any] | None, str | None]:
    """Faz uma única consulta ao Nominatim. Retorna (resultado, erro_fatal)."""
    s = sessao or requests.Session()
    headers = {
        "User-Agent": USER_AGENT,
        "From": CONTATO_EMAIL,
        "Accept": "application/json",
        "Accept-Language": "pt-BR,pt;q=0.9",
    }
    try:
        resp = s.get(NOMINATIM_URL, params=params, headers=headers, timeout=TIMEOUT)
    except requests.RequestException as e:
        return None, f"rede:{type(e).__name__}"
    if resp.status_code in (429, 503):
        return None, f"rate_limit:{resp.status_code}"
    if resp.status_code >= 400:
        return None, f"http:{resp.status_code}"
    try:
        dados = resp.json()
    except ValueError:
        return None, "json_invalido"
    if not isinstance(dados, list) or not dados:
        return None, None
    item = dados[0]
    try:
        lat = float(item["lat"])
        lon = float(item["lon"])
    except (KeyError, TypeError, ValueError):
        return None, None
    if not coordenada_no_brasil(lat, lon):
        return None, None
    nivel, precisao = classificar_precisao(item, pediu_numero=pediu_numero)
    osm_tipo = str(item.get("addresstype") or item.get("type") or "")[:40]
    return {
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "nivel": nivel,
        "precisao": precisao,
        "osm_tipo": osm_tipo,
    }, None


def selecionar_fila(
    df: pd.DataFrame,
    *,
    prioridade_cnpjs: set[str] | None = None,
    enriquecidos_cnpjs: set[str] | None = None,
    ja_melhorados: set[str] | None = None,
    limite: int = LIMITE_PADRAO,
) -> pd.DataFrame:
    """Seleciona empresas elegíveis em ordem de prioridade:
    1. Compradas / mais buscadas / pedidas pelo admin
    2. Já enriquecidas pelas frentes A-D
    3. Demais vendáveis com precisão >= 3 (CEP/bairro/município) ou 0, por maior score.

    Regra de privacidade: natureza 2135 (pn=True) nunca entra na fila de geocodificação exata.
    """
    if df.empty:
        return df.iloc[0:0].copy()
    lim = max(1, min(LIMITE_MAX, int(limite)))
    prio = prioridade_cnpjs or set()
    enriq = enriquecidos_cnpjs or set()
    feitos = ja_melhorados or set()

    work = df.copy()
    work["cnpj"] = _cnpj.coluna(work["cnpj"])
    # Exclui pessoa natural (2135), quem já tem endereço exato (nivel 1) e quem já foi melhorado.
    pn_col = work["pn"].fillna(False).astype(bool) if "pn" in work.columns else pd.Series(False, index=work.index)
    nivel_col = pd.to_numeric(work.get("nivel", 0), errors="coerce").fillna(0).astype(int)
    mask = (~pn_col) & ((nivel_col == 0) | (nivel_col >= 2)) & (~work["cnpj"].isin(feitos))
    work = work.loc[mask].copy()
    if work.empty:
        return work

    work["_nivel"] = nivel_col.loc[work.index]
    # Prioridade: 0 = comprada/buscada, 1 = já enriquecida, 2 = demais (preferindo nivel 0 ou >=3 antes de nivel 2)
    def _tier(row_cnpj: str, niv: int) -> int:
        if row_cnpj in prio:
            return 0
        if row_cnpj in enriq:
            return 1
        return 2 if (niv == 0 or niv >= 3) else 3

    work["_tier"] = [_tier(c, n) for c, n in zip(work["cnpj"], work["_nivel"])]
    work["_score"] = pd.to_numeric(work.get("score", 0), errors="coerce").fillna(0).astype(int)
    work = work.sort_values(["_tier", "_score", "cnpj"], ascending=[True, False, True])
    return work.head(lim).drop(columns=["_tier", "_score", "_nivel"])


def geocodificar_lote(
    fila: pd.DataFrame,
    cache_df: pd.DataFrame | None = None,
    *,
    consultar: Callable[[dict[str, str], bool], tuple[dict[str, Any] | None, str | None]] | None = None,
    intervalo_s: float = INTERVALO_MIN_S,
    dormir: Callable[[float], None] = time.sleep,
    relogio: Callable[[], float] = time.monotonic,
    agora_ts: int | None = None,
) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, Any]]:
    """Executa geocodificação sequencial (<= 1 req/s) usando cache permanente.

    Retorna (novos_geo_df, cache_atualizado_df, resumo).
    """
    ts = int(agora_ts if agora_ts is not None else time.time())
    cache_map: dict[str, dict[str, Any]] = {}
    if cache_df is not None and not cache_df.empty:
        for rec in cache_df.to_dict("records"):
            k = str(rec.get("chave") or "")
            if k:
                cache_map[k] = rec

    sessao = requests.Session()
    chamar = consultar or (lambda p, pn: consultar_nominatim(p, sessao=sessao, pediu_numero=pn))

    resultados: list[dict[str, Any]] = []
    consultas_http = 0
    acertos_cache = 0
    melhorados = 0
    nao_encontrados = 0
    erros = 0
    falhas_seguidas = 0
    parou_por: str | None = None
    ultima_chamada = 0.0

    for row in fila.to_dict("records"):
        if bool(row.get("pn")):
            continue
        params = montar_query_nominatim(row)
        if not params:
            continue
        chave = chave_endereco(
            row.get("logradouro"), row.get("numero"), row.get("cep"), row.get("municipio_nome"), row.get("uf")
        )
        nivel_atual = int(row.get("nivel") or 0)
        cached = cache_map.get(chave)

        achado: dict[str, Any] | None = None
        if cached and _cache_valido(cached, ts):
            acertos_cache += 1
            if bool(cached.get("achou")):
                achado = cached
        else:
            if consultas_http > 0 and intervalo_s > 0:
                espera = intervalo_s - (relogio() - ultima_chamada)
                if espera > 0:
                    dormir(espera)
            ultima_chamada = relogio()
            pediu_num = bool(_norm(row.get("numero")) and _norm(row.get("numero")) not in ("SN", "S N", "0"))
            achado, erro = chamar(params, pediu_num)
            consultas_http += 1
            if erro:
                erros += 1
                if erro.startswith("rate_limit"):
                    parou_por = erro
                    break
                falhas_seguidas += 1
                if falhas_seguidas >= FALHAS_PARA_PARAR:
                    parou_por = f"falhas_seguidas:{erro}"
                    break
                continue
            falhas_seguidas = 0
            if achado:
                cache_map[chave] = {
                    "chave": chave,
                    "lat": achado["lat"],
                    "lon": achado["lon"],
                    "nivel": int(achado["nivel"]),
                    "precisao": achado["precisao"],
                    "osm_tipo": achado.get("osm_tipo", ""),
                    "achou": True,
                    "consultado_em": ts,
                }
            else:
                nao_encontrados += 1
                cache_map[chave] = {
                    "chave": chave,
                    "lat": None,
                    "lon": None,
                    "nivel": 0,
                    "precisao": "nao_localizado",
                    "osm_tipo": "",
                    "achou": False,
                    "consultado_em": ts,
                }

        if achado and achado.get("lat") is not None and achado.get("lon") is not None:
            novo_nivel = int(achado["nivel"])
            if nivel_atual == 0 or novo_nivel < nivel_atual:
                melhorados += 1
                resultados.append({
                    "cnpj": str(row["cnpj"]),
                    "uf": str(row.get("uf") or ""),
                    "lat": float(achado["lat"]),
                    "lon": float(achado["lon"]),
                    "nivel": novo_nivel,
                    "precisao": str(achado["precisao"]),
                    "fonte": "nominatim",
                    "atualizado_em": ts,
                })

    novos_df = pd.DataFrame(resultados, columns=COLUNAS_GEO) if resultados else geo_vazio()
    cache_out = pd.DataFrame(list(cache_map.values()), columns=COLUNAS_CACHE) if cache_map else cache_vazio()
    resumo = {
        "fila": len(fila),
        "consultas_http": consultas_http,
        "acertos_cache": acertos_cache,
        "melhorados": melhorados,
        "nao_encontrados": nao_encontrados,
        "erros": erros,
        "parou_por": parou_por,
        "cache_total": len(cache_out),
    }
    return novos_df, cache_out, resumo


def mesclar_geo(antigo: pd.DataFrame | None, novo: pd.DataFrame) -> pd.DataFrame:
    """Mescla resultados mantendo sempre a melhor precisão (menor nivel > 0) por CNPJ."""
    partes = [d for d in (antigo, novo) if d is not None and not d.empty]
    if not partes:
        return geo_vazio()
    df = pd.concat(partes, ignore_index=True)
    df["nivel"] = pd.to_numeric(df["nivel"], errors="coerce").fillna(9).astype(int)
    df["atualizado_em"] = pd.to_numeric(df["atualizado_em"], errors="coerce").fillna(0).astype(int)
    df = df.sort_values(["cnpj", "nivel", "atualizado_em"], ascending=[True, True, False])
    df = df.drop_duplicates(subset=["cnpj"], keep="first")
    return df[COLUNAS_GEO].reset_index(drop=True)


def _ler_parquet_cifrado(dep: Deposito, nome: str, contexto: str) -> pd.DataFrame | None:
    if nome not in dep.r.arquivos:
        return None
    raw = dep._abrir(nome, contexto)
    return pd.read_parquet(io.BytesIO(raw))


def _gravar_parquet_cifrado(dep: Deposito, nome: str, contexto: str, df: pd.DataFrame) -> None:
    buf = io.BytesIO()
    df.to_parquet(buf, index=False)
    dep._gravar(nome, de_privado.cifrar_bytes(buf.getvalue(), dep.chave, contexto))


def enviar_geo_api(novos: pd.DataFrame, resumo: dict[str, Any], uf: str) -> None:
    """Envia coordenadas melhoradas ao D1 (admin) se API e ROBO_TOKEN estiverem configurados."""
    api_url = os.environ.get("GEOMARKET_API_URL", "").strip().rstrip("/")
    token = os.environ.get("ROBO_TOKEN", "").strip()
    if not api_url or not token:
        return
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if not novos.empty:
        itens = novos.to_dict("records")
        for i in range(0, len(itens), 200):
            try:
                requests.post(
                    f"{api_url}/api/robos/geo",
                    headers=headers,
                    json={"itens": itens[i : i + 200]},
                    timeout=30,
                )
            except requests.RequestException:
                break
    try:
        requests.post(
            f"{api_url}/api/robos/progresso",
            headers=headers,
            json={
                "frente": "G",
                "uf": uf,
                "estado": "bloqueada" if (resumo.get("parou_por") or "").startswith("rate_limit") else "ok",
                "fila": resumo.get("fila", 0),
                "feitos": resumo.get("consultas_http", 0) + resumo.get("acertos_cache", 0),
                "achados": resumo.get("melhorados", 0),
                "erros": resumo.get("erros", 0),
                "detalhe": f"Nominatim {uf}: {resumo.get('melhorados', 0)} melhorados, {resumo.get('acertos_cache', 0)} cache",
            },
            timeout=15,
        )
    except requests.RequestException:
        pass


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Geocodificação lenta via OSM Nominatim (<= 1 req/s)")
    ap.add_argument("--uf", default="", help="UF de 2 letras; vazio usa rodízio diário")
    ap.add_argument("--limite", type=int, default=int(os.environ.get("NOMINATIM_LIMITE", LIMITE_PADRAO)))
    ap.add_argument("--versao", default=os.environ.get("GEOMARKET_VERSAO", "2026-11"))
    ap.add_argument("--privado-dir", default="", help="Pasta local com privado-UF.bin/indice (pula download)")
    args = ap.parse_args(argv)

    uf = args.uf.strip().upper() or ufs_rodizio_geo(1)[0]
    if uf not in UFS:
        raise SystemExit(f"UF inválida: {uf}")

    from geomarket.publicar import Release

    repo_dados = os.environ.get("GEOMARKET_REPO_DADOS", "").strip()
    token_dados = os.environ.get("DADOS_TOKEN", "").strip()
    chave = de_privado.chave_de_env()

    if args.privado_dir:
        pdir = Path(args.privado_dir)
        df_uf = de_privado.ler_uf(
            pdir / f"privado-{uf}.bin", pdir / f"privado-{uf}.indice", versao=args.versao, uf=uf, chave=chave
        )
        dep = None
        cache_df = cache_vazio()
        geo_antigo = geo_vazio()
        enriq_cnpjs: set[str] = set()
    else:
        if not repo_dados or not token_dados:
            raise SystemExit("GEOMARKET_REPO_DADOS e DADOS_TOKEN são obrigatórios sem --privado-dir.")
        rel_dados = Release(repo_dados, f"dados-{args.versao}", token_dados)
        rel_enriq = Release(repo_dados, ETIQUETA, token_dados)
        dep = Deposito(rel_enriq, chave)
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            tp = Path(tmp)
            b_path, i_path = tp / f"privado-{uf}.bin", tp / f"privado-{uf}.indice"
            rel_dados.trazer(f"privado-{uf}.bin", b_path)
            rel_dados.trazer(f"privado-{uf}.indice", i_path)
            df_uf = de_privado.ler_uf(b_path, i_path, versao=args.versao, uf=uf, chave=chave)
        cache_df = _ler_parquet_cifrado(dep, CACHE_ARQUIVO, "nominatim/cache")
        geo_antigo = _ler_parquet_cifrado(dep, GEO_ATUAL_ARQUIVO, "nominatim/geo")
        atual_df = dep.atual()
        enriq_cnpjs = set(atual_df["cnpj"].astype(str)) if atual_df is not None and not atual_df.empty else set()

    # Anexa nome do município a partir da tabela de referência local
    ref_path = Path(__file__).resolve().parents[3] / "data" / "ref" / "municipios.json"
    if ref_path.exists() and not df_uf.empty:
        bruto = json.loads(ref_path.read_text(encoding="utf-8"))
        por_tom = {int(x["tom"]): x["nome"] for x in bruto if x.get("tom") is not None}
        por_ibge = {int(x["ibge"]): x["nome"] for x in bruto if x.get("ibge") is not None}
        df_uf["municipio_nome"] = df_uf["municipio"].map(
            lambda x: (por_ibge.get(int(x)) or por_tom.get(int(x), "")) if pd.notna(x) else ""
        )

    ja_melhorados = (
        set(geo_antigo.loc[geo_antigo["nivel"] <= 1, "cnpj"].astype(str))
        if geo_antigo is not None and not geo_antigo.empty
        else set()
    )
    fila = selecionar_fila(df_uf, enriquecidos_cnpjs=enriq_cnpjs, ja_melhorados=ja_melhorados, limite=args.limite)
    novos_df, cache_out, resumo = geocodificar_lote(fila, cache_df)

    if dep is not None:
        if not cache_out.empty:
            _gravar_parquet_cifrado(dep, CACHE_ARQUIVO, "nominatim/cache", cache_out)
        geo_final = mesclar_geo(geo_antigo, novos_df)
        if not geo_final.empty:
            _gravar_parquet_cifrado(dep, GEO_ATUAL_ARQUIVO, "nominatim/geo", geo_final)
        enviar_geo_api(novos_df, resumo, uf)

    print(json.dumps({"uf": uf, **resumo}, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
