"""Geocodificação lenta e contínua via OSM Nominatim, respeitando estritamente a política pública.

Regras da política do Nominatim (https://operations.osmfoundation.org/policies/nominatim/):
  - Máximo 1 requisição por segundo (usamos >= 1,1s entre chamadas).
  - User-Agent identificável com projeto e e-mail de contato.
  - Cache permanente cifrado no repositório privado: o mesmo endereço nunca é consultado duas vezes.
  - Zero requisições paralelas; zero uso como autocomplete.
  - Parada definitiva no dia em HTTP 429 ou 403, com data "parado_ate" persistida em estado cifrado.
  - Teto rígido de 1.000 consultas HTTP por dia (UTC).
  - Natureza 2135 (empresário individual / pn=True): nunca envia logradouro/número ao Nominatim
    (somente CEP ou bairro + município) e precisão máxima gravada é bairro (nivel >= 4).
  - Logs públicos: imprime somente contadores (processados, melhorados, erros, erro_429).

Ordem da fila: empresas prioritárias primeiro; depois, maior qualidade do enriquecimento (calcular_qualidade),
maior score do lead e, por fim, CNPJ. Empresas sem achado de enriquecimento ficam nos grupos 2 e 3.
"""

from __future__ import annotations

import argparse
import hashlib
import heapq
import io
import json
import os
import re
import sys
import tempfile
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
from .esquema import COLUNAS as COLUNAS_ENRIQUECIMENTO, _cardapio_falso, _como_dict_extra

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
CONTATO_EMAIL = "infotech.business.ia@gmail.com"
USER_AGENT = f"InfoTechBIGeoMarket/1.0 (+https://github.com/infotechbusinessia-art/geomarket; contato: {CONTATO_EMAIL})"
INTERVALO_MIN_S = 1.1
TIMEOUT = (5, 15)
LIMITE_PADRAO = 250
LIMITE_MAX = 400
TETO_DIARIO = 1000
# Com o centro da rua gravado como nível 2 pelo CNEFE, o nível 2 saiu da fila: a cota diária vai só para os níveis 3 a 5.
# Estimativa registrada no log (só contador); o limite de 1 req/s e o teto diário não mudam.
REDUCAO_ESPERADA_NIVEL2_DIA = 1000
_CNPJ_DIRETO = re.compile(r"[0-9A-Z]{12}[0-9]{2}")
FALHAS_PARA_PARAR = 3
CACHE_ARQUIVO = "nominatim-cache.parquet.aes"
GEO_ATUAL_ARQUIVO = "geo-atual.parquet.aes"
ESTADO_ARQUIVO = "nominatim-estado.json.aes"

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


def _eh_ei(row: dict[str, Any]) -> bool:
    """Identifica empresário individual (natureza 2135 / pn=True) para aplicar restrição LGPD."""
    if bool(row.get("pn")):
        return True
    nat = str(row.get("natureza") or row.get("natureza_juridica") or "").strip()
    return nat == "2135"


def _hoje_utc(agora_ts: int | None = None) -> str:
    dt = datetime.fromtimestamp(agora_ts, tz=timezone.utc) if agora_ts is not None else datetime.now(timezone.utc)
    return dt.strftime("%Y-%m-%d")


def estado_vazio(hoje: str | None = None) -> dict[str, Any]:
    return {"dia": hoje or _hoje_utc(), "consultas": 0, "parado_ate": None}


def chave_endereco(
    logradouro: Any,
    numero: Any,
    cep: Any,
    municipio: Any,
    uf: Any,
    *,
    ei: bool = False,
    bairro: Any = None,
) -> str:
    """Chave determinística para o cache permanente de endereços.

    Para empresário individual (ei=True), nunca inclui logradouro ou número.
    """
    if ei:
        partes = [
            "EI",
            _norm(bairro),
            _cep_limpo(cep),
            _norm(municipio),
            _norm(uf)[:2],
        ]
    else:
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


def _cache_valido(linha: dict[str, Any], _agora_ts: int) -> bool:
    """Política Nominatim: nunca repetir um endereço que já está no cache (positivo ou negativo)."""
    return bool(linha)


def montar_query_nominatim(row: dict[str, Any]) -> dict[str, str] | None:
    """Monta busca estruturada para o Nominatim.

    LGPD (natureza 2135 / empresário individual): nunca envia logradouro nem número —
    somente CEP ou bairro + município.
    """
    cep = _cep_limpo(row.get("cep"))
    mun = str(row.get("municipio_nome") or "").strip()
    uf = _norm(row.get("uf"))[:2]
    bairro = _norm(row.get("bairro"))

    params: dict[str, str] = {
        "format": "jsonv2",
        "addressdetails": "1",
        "limit": "1",
        "countrycodes": "br",
        "country": "Brazil",
        "email": CONTATO_EMAIL,
    }

    if _eh_ei(row):
        if cep:
            params["postalcode"] = f"{cep[:5]}-{cep[5:]}"
            if mun:
                params["city"] = mun
            if uf:
                params["state"] = uf
            return params
        if bairro and mun:
            partes = [bairro, mun] + ([uf] if uf else []) + ["Brazil"]
            return {
                "format": "jsonv2",
                "addressdetails": "1",
                "limit": "1",
                "countrycodes": "br",
                "email": CONTATO_EMAIL,
                "q": ", ".join(partes),
            }
        return None

    logr = _norm(row.get("logradouro"))
    num = _norm(row.get("numero"))
    if not logr and not cep:
        return None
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
    if resp.status_code in (429, 403, 503):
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


def _tem(v: Any) -> bool:
    """Verdadeiro só para um achado com conteúdo; trata NaN e pd.NA como ausentes."""
    if v is None:
        return False
    if isinstance(v, str):
        return bool(v.strip()) and v.strip().lower() not in ("nan", "none", "null")
    if isinstance(v, dict):
        return any(_tem(x) for x in v.values())
    if isinstance(v, (list, tuple)):
        return any(_tem(x) for x in v)
    try:
        if pd.isna(v):
            return False
    except (TypeError, ValueError):
        return False
    if isinstance(v, (bool, int, float)) or type(v).__module__ == "numpy":
        return bool(v)
    return False


_CONTATOS = ("instagram", "facebook", "tiktok", "youtube", "linkedin", "twitter", "x", "link_bio",
             "whatsapp", "telefone", "email", "phone", "nome_osm")


def calcular_qualidade(atual: pd.DataFrame | None) -> dict[str, int]:
    """Qualidade do enriquecimento por CNPJ, a partir de Deposito.atual(). Só entram empresas com pontos > 0.

    Cada frente conta apenas achados reais; conferência sem achado, erro, alerta e subtipo não pontuam.
      - A: 1 ponto se há registro encontrado nas listas públicas (sanção ou dívida ativa).
      - B: 2 pontos por site encontrado e 1 por sinais de contato/redes (uma vez).
      - C: 2 pontos por cardápio ou produtos e 1 por outro conteúdo extraído do site.
      - D: 2 pontos por avaliação de reputação encontrada.
    Máximo: 9 pontos.
    """
    if atual is None or atual.empty:
        return {}
    out: dict[str, int] = {}
    dados = atual.reindex(columns=COLUNAS_ENRIQUECIMENTO)
    for cnpj, site, sancao, divida, nota_faixa, redes, cardapio, extra in dados.itertuples(index=False, name=None):
        empresa = str(cnpj)
        if not _CNPJ_DIRETO.fullmatch(empresa):
            empresa = _cnpj.limpar(cnpj)
        if not empresa:
            continue
        x = _como_dict_extra(extra)
        ficha = x.get("ficha") if isinstance(x.get("ficha"), dict) else {}
        menu = ficha.get("cardapio") if isinstance(ficha.get("cardapio"), dict) else {}
        sinais = ficha.get("sinais") if isinstance(ficha.get("sinais"), dict) else {}
        q = 0
        if _tem(sancao) or _tem(divida):
            q += 1
        if isinstance(site, str) and _tem(site):
            q += 2
        if (_tem(redes) or any(_tem(x.get(k)) for k in _CONTATOS)
                or any(_tem(sinais.get(k)) for k in ("whatsapp", "delivery"))):
            q += 1
        legado = isinstance(x.get("cardapio"), str) and _tem(x.get("cardapio")) and (
            "ficha" in x or not _cardapio_falso(x))
        if _tem(cardapio) or _tem(menu.get("tem")) or _tem(menu.get("itens")) or _tem(x.get("produtos")) or legado:
            q += 2
        if any(_tem(x.get(k)) for k in ("cozinha", "cuisine", "resumo", "horario", "opening_hours", "preco")) or any(
            _tem(ficha.get(k)) for k in ("resumo", "diferenciais", "preco")
        ):
            q += 1
        nota = None
        for v in (x.get("nota"), x.get("nota_ra"), nota_faixa):
            if isinstance(v, bool) or not _tem(v):
                continue
            try:
                n = float(v)
            except (TypeError, ValueError):
                continue
            if n > 0 and n != float("inf"):
                nota = n
                break
        if nota is not None:
            q += 2
        if q > 0:
            out[empresa] = max(q, out.get(empresa, 0))
    return out


def selecionar_fila(
    df: pd.DataFrame,
    *,
    prioridade_cnpjs: set[str] | None = None,
    enriquecidos_cnpjs: dict[str, int] | None = None,
    ja_melhorados: set[str] | None = None,
    limite: int = LIMITE_PADRAO,
) -> pd.DataFrame:
    """Seleciona empresas elegíveis em ordem de prioridade:
    0. Compradas / mais buscadas / pedidas pelo admin
    1. Enriquecidas pelas frentes A-D, com qualidade > 0, da maior para a menor qualidade
    2. Demais vendáveis (ou com qualidade 0) com precisão >= 3 (CEP/bairro/município) ou 0
    3. Demais vendáveis (ou com qualidade 0) já localizadas na rua (precisão 2)

    Dentro de cada grupo: maior qualidade do enriquecimento, depois maior score do lead, depois CNPJ.
    enriquecidos_cnpjs mapeia CNPJ -> qualidade (calcular_qualidade).

    Regra de privacidade: natureza 2135 (pn=True) nunca entra na fila de geocodificação exata.
    """
    if df.empty:
        return df.iloc[0:0].copy()
    lim = max(1, min(LIMITE_MAX, int(limite)))
    prio = prioridade_cnpjs or set()
    enriq = enriquecidos_cnpjs or {}
    feitos = ja_melhorados or set()

    work = df.copy()
    work["cnpj"] = _cnpj.coluna(work["cnpj"])
    # Exclui pessoa natural (2135), quem já tem endereço exato (nivel 1) e quem já foi melhorado.
    pn_col = work["pn"].fillna(False).astype(bool) if "pn" in work.columns else pd.Series(False, index=work.index)
    nat_col = (
        work["natureza"].astype(str).str.strip() == "2135"
        if "natureza" in work.columns
        else pd.Series(False, index=work.index)
    )
    nivel_col = pd.to_numeric(work.get("nivel", 0), errors="coerce").fillna(0).astype(int)
    # Só o que continua no CEP, bairro ou município (níveis 3 a 5) ou sem nível; nível 1 e 2 (rua) já bastam.
    mask = (~(pn_col | nat_col)) & ((nivel_col == 0) | (nivel_col >= 3)) & (~work["cnpj"].isin(feitos))
    work = work.loc[mask].copy()
    if work.empty:
        return work

    work["_nivel"] = nivel_col.loc[work.index]
    def _tier(row_cnpj: str, niv: int) -> int:
        if row_cnpj in prio:
            return 0
        if enriq.get(row_cnpj, 0) > 0:
            return 1
        return 2 if (niv == 0 or niv >= 3) else 3

    work["_tier"] = [_tier(c, n) for c, n in zip(work["cnpj"], work["_nivel"])]
    work["_score"] = pd.to_numeric(work.get("score", 0), errors="coerce").fillna(0).astype(int)
    work["_qualidade"] = [max(0, int(enriq.get(c, 0))) for c in work["cnpj"]]
    work = work.sort_values(["_tier", "_qualidade", "_score", "cnpj"], ascending=[True, False, False, True])
    return work.head(lim).drop(columns=["_tier", "_qualidade", "_score", "_nivel"])


def geocodificar_lote(
    fila: pd.DataFrame,
    cache_df: pd.DataFrame | None = None,
    *,
    consultar: Callable[[dict[str, str], bool], tuple[dict[str, Any] | None, str | None]] | None = None,
    intervalo_s: float = INTERVALO_MIN_S,
    dormir: Callable[[float], None] = time.sleep,
    relogio: Callable[[], float] = time.monotonic,
    agora_ts: int | None = None,
    estado: dict[str, Any] | None = None,
    teto_diario: int = TETO_DIARIO,
    concluidas: set[str] | None = None,
) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, Any]]:
    """Executa geocodificação sequencial (<= 1 req/s) usando cache permanente.

    Respeita:
      - parada definitiva no dia em 429/403 (persiste parado_ate no estado);
      - teto diário rígido (padrão 1.000 consultas HTTP/dia UTC);
      - cache permanente sem reconsulta;
      - LGPD natureza 2135 (sem logradouro/número, precisão máxima = bairro).

    Retorna (novos_geo_df, cache_atualizado_df, resumo).
    """
    ts = int(agora_ts if agora_ts is not None else time.time())
    hoje = _hoje_utc(ts)
    est = estado if estado is not None else estado_vazio(hoje)
    if est.get("dia") != hoje:
        est["dia"] = hoje
        est["consultas"] = 0
        if est.get("parado_ate") and str(est["parado_ate"]) < hoje:
            est["parado_ate"] = None

    cache_map: dict[str, dict[str, Any]] = {}
    if cache_df is not None and not cache_df.empty:
        for rec in cache_df.to_dict("records"):
            k = str(rec.get("chave") or "")
            if k:
                cache_map[k] = rec

    if est.get("parado_ate") and str(est["parado_ate"]) >= hoje:
        cache_out = pd.DataFrame(list(cache_map.values()), columns=COLUNAS_CACHE) if cache_map else cache_vazio()
        return geo_vazio(), cache_out, {
            "processados": 0,
            "fila": len(fila),
            "consultas_http": 0,
            "acertos_cache": 0,
            "melhorados": 0,
            "nao_encontrados": 0,
            "erros": 0,
            "erro_429": 0,
            "parou_por": f"parado_ate:{est['parado_ate']}",
            "parado_ate": est["parado_ate"],
            "consultas_dia": int(est.get("consultas") or 0),
            "cache_total": len(cache_out),
        }

    consultas_previas = int(est.get("consultas") or 0)
    restante_dia = max(0, int(teto_diario) - consultas_previas)

    sessao = requests.Session()
    chamar = consultar or (lambda p, pn: consultar_nominatim(p, sessao=sessao, pediu_numero=pn))

    resultados: list[dict[str, Any]] = []
    processados = 0
    consultas_http = 0
    acertos_cache = 0
    melhorados = 0
    nao_encontrados = 0
    erros = 0
    erro_429 = 0
    falhas_seguidas = 0
    parou_por: str | None = None
    ultima_chamada = 0.0

    for row in fila.to_dict("records"):
        eh_ei = _eh_ei(row)
        params = montar_query_nominatim(row)
        if not params:
            continue
        chave = chave_endereco(
            row.get("logradouro"),
            row.get("numero"),
            row.get("cep"),
            row.get("municipio_nome"),
            row.get("uf"),
            ei=eh_ei,
            bairro=row.get("bairro"),
        )
        nivel_atual = int(row.get("nivel") or 0)
        cached = cache_map.get(chave)

        achado: dict[str, Any] | None = None
        if cached and _cache_valido(cached, ts):
            acertos_cache += 1
            processados += 1
            if concluidas is not None:
                concluidas.add(str(row["cnpj"]))
            if bool(cached.get("achou")):
                achado = cached
        else:
            if consultas_http >= restante_dia:
                parou_por = "teto_diario"
                break
            if consultas_http > 0 and intervalo_s > 0:
                espera = intervalo_s - (relogio() - ultima_chamada)
                if espera > 0:
                    dormir(espera)
            ultima_chamada = relogio()
            pediu_num = (not eh_ei) and bool(_norm(row.get("numero")) and _norm(row.get("numero")) not in ("SN", "S N", "0"))
            achado, erro = chamar(params, pediu_num)
            consultas_http += 1
            processados += 1
            if erro:
                erros += 1
                if erro in ("rate_limit:429", "rate_limit:403"):
                    erro_429 += 1
                    est["parado_ate"] = hoje
                    parou_por = erro
                    break
                if erro.startswith("rate_limit"):
                    parou_por = erro
                    break
                falhas_seguidas += 1
                if falhas_seguidas >= FALHAS_PARA_PARAR:
                    parou_por = f"falhas_seguidas:{erro}"
                    break
                continue
            falhas_seguidas = 0
            if concluidas is not None:
                concluidas.add(str(row["cnpj"]))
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
            nova_precisao = str(achado["precisao"])
            if eh_ei:
                novo_nivel = max(4, novo_nivel)
                nova_precisao = "bairro" if novo_nivel <= 4 else "municipio"
            if nivel_atual == 0 or novo_nivel < nivel_atual:
                melhorados += 1
                resultados.append({
                    "cnpj": str(row["cnpj"]),
                    "uf": str(row.get("uf") or ""),
                    "lat": float(achado["lat"]),
                    "lon": float(achado["lon"]),
                    "nivel": novo_nivel,
                    "precisao": nova_precisao,
                    "fonte": "nominatim",
                    "atualizado_em": ts,
                    "pn": bool(eh_ei),
                })

    est["dia"] = hoje
    est["consultas"] = consultas_previas + consultas_http

    if resultados:
        novos_df = pd.DataFrame(resultados)
        for col in COLUNAS_GEO:
            if col not in novos_df.columns:
                novos_df[col] = None
        novos_df = novos_df[COLUNAS_GEO + (["pn"] if "pn" in novos_df.columns else [])]
    else:
        novos_df = geo_vazio()

    cache_out = pd.DataFrame(list(cache_map.values()), columns=COLUNAS_CACHE) if cache_map else cache_vazio()
    resumo = {
        "processados": processados,
        "fila": len(fila),
        "consultas_http": consultas_http,
        "acertos_cache": acertos_cache,
        "melhorados": melhorados,
        "nao_encontrados": nao_encontrados,
        "erros": erros,
        "erro_429": erro_429,
        "parou_por": parou_por,
        "parado_ate": est.get("parado_ate"),
        "consultas_dia": int(est["consultas"]),
        "cache_total": len(cache_out),
    }
    return novos_df, cache_out, resumo


def mesclar_geo(antigo: pd.DataFrame | None, novo: pd.DataFrame) -> pd.DataFrame:
    """Mescla resultados mantendo sempre a melhor precisão (menor nivel > 0) por CNPJ; empate fica com o antigo."""
    partes = [d[COLUNAS_GEO] for d in (antigo, novo) if d is not None and not d.empty]
    if not partes:
        return geo_vazio()
    n_antigo = len(antigo) if antigo is not None and not antigo.empty else 0
    df = pd.concat(partes, ignore_index=True)
    df["nivel"] = pd.to_numeric(df["nivel"], errors="coerce").fillna(9).astype(int)
    df["atualizado_em"] = pd.to_numeric(df["atualizado_em"], errors="coerce").fillna(0).astype(int)
    # Empate de nível: fica o ponto que já estava gravado (antigo vem primeiro).
    df["_ordem"] = [0] * n_antigo + [1] * (len(df) - n_antigo)
    df = df.sort_values(["cnpj", "nivel", "_ordem"], ascending=[True, True, True], kind="stable")
    df = df.drop_duplicates(subset=["cnpj"], keep="first")
    return df[COLUNAS_GEO].reset_index(drop=True)



def _ler_parquet_cifrado(dep: Deposito, nome: str, contexto: str) -> pd.DataFrame | None:
    if nome not in dep.r.arquivos:
        return None
    raw = dep._abrir(nome, contexto)
    return pd.read_parquet(io.BytesIO(raw))


def _gravar_seguro(dep: Deposito, nome: str, corpo: bytes) -> None:
    """Sobe o arquivo novo antes de tirar o anterior: o cache permanente não pode se perder numa falha de envio."""
    r = dep.r
    novo = nome + ".novo"
    if nome not in r.arquivos:
        dep._gravar(nome, corpo)
    else:
        if novo in r.arquivos:
            r.apagar(novo)
        dep._gravar(novo, corpo)
        if not r.abrir(criar=False):
            raise SystemExit("A release de enriquecimento não existe.")
        r.apagar(nome)
        r.renomear(novo, nome)
    if not r.abrir(criar=False):
        raise SystemExit("A release de enriquecimento não existe.")


def _gravar_parquet_cifrado(dep: Deposito, nome: str, contexto: str, df: pd.DataFrame) -> None:
    buf = io.BytesIO()
    df.to_parquet(buf, index=False)
    _gravar_seguro(dep, nome, de_privado.cifrar_bytes(buf.getvalue(), dep.chave, contexto))


def _recuperar_arquivos(dep: Deposito) -> None:
    """Termina uma troca interrompida entre apagar o arquivo anterior e renomear o novo."""
    r = dep.r
    for nome, contexto in (
        (CACHE_ARQUIVO, "nominatim/cache"),
        (GEO_ATUAL_ARQUIVO, "nominatim/geo"),
        (ESTADO_ARQUIVO, "nominatim/estado"),
    ):
        novo = nome + ".novo"
        if nome not in r.arquivos and novo in r.arquivos:
            dep._abrir(novo, contexto)
            r.renomear(novo, nome)


def _ler_estado(dep: Deposito | None) -> dict[str, Any]:
    if dep is None or ESTADO_ARQUIVO not in dep.r.arquivos:
        return estado_vazio()
    # Um estado ilegível para tudo: recomeçar do zero apagaria o teto diário e a pausa por 429/403.
    try:
        raw = dep._abrir(ESTADO_ARQUIVO, "nominatim/estado")
        dados = json.loads(raw.decode("utf-8"))
        if isinstance(dados, dict):
            return dados
    except SystemExit:
        raise
    except requests.RequestException:
        raise
    except Exception:
        pass
    raise SystemExit(f"{ESTADO_ARQUIVO} existe, mas não é um estado válido. Nada foi substituído.")


def _gravar_estado(dep: Deposito, estado: dict[str, Any]) -> None:
    raw = json.dumps(estado, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    _gravar_seguro(dep, ESTADO_ARQUIVO, de_privado.cifrar_bytes(raw, dep.chave, "nominatim/estado"))


def _itens_api(novos: pd.DataFrame) -> list[dict[str, Any]]:
    itens: list[dict[str, Any]] = []
    for rec in novos.to_dict("records"):
        it = {c: str(rec[c]) for c in ("cnpj", "uf", "precisao", "fonte")}
        it.update({
            "lat": float(rec["lat"]),
            "lon": float(rec["lon"]),
            "nivel": int(rec["nivel"]),
            "atualizado_em": int(rec["atualizado_em"]),
            # Sem indicação explícita, trata como pessoa natural (mais restritivo).
            "pn": not (rec.get("pn") is not None and not bool(rec.get("pn"))),
        })
        itens.append(it)
    return itens


def enviar_geo_api(
    novos: pd.DataFrame,
    resumo: dict[str, Any],
    uf: str,
    *,
    pendentes: list[dict[str, Any]] | None = None,
    confirmar: Callable[[int], None] | None = None,
) -> bool:
    """Envia coordenadas melhoradas ao D1 (admin). Devolve False se alguma parte não foi gravada."""
    api_url = os.environ.get("GEOMARKET_API_URL", "").strip().rstrip("/")
    token = os.environ.get("ROBO_TOKEN", "").strip()
    itens = [*(pendentes or []), *(_itens_api(novos) if not novos.empty else [])]
    # Uma empresa por envio: fica a última versão.
    itens = list({it["cnpj"]: it for it in itens}.values())
    if not api_url or not token:
        return False
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    ok = True
    enviados = 0
    for i in range(0, len(itens), 200):
        lote = itens[i : i + 200]
        try:
            resp = requests.post(
                f"{api_url}/api/robos/geo",
                headers=headers,
                json={"itens": lote},
                timeout=60,
                allow_redirects=False,
            )
            if not 200 <= resp.status_code < 300:
                print(json.dumps({"erro_api_geo": resp.status_code}), flush=True)
                ok = False
                break
            corpo = resp.json()
            if not isinstance(corpo, dict) or not corpo.get("ok"):
                print(json.dumps({"erro_api_geo": "resposta_invalida"}), flush=True)
                ok = False
                break
            enviados += len(lote)
            if confirmar:
                confirmar(len(lote))
            ignorados = len(lote) - int(corpo.get("gravados", len(lote)))
            if ignorados > 0:
                print(json.dumps({"api_ignorados": ignorados}), flush=True)
        except (requests.RequestException, ValueError, TypeError) as e:
            print(json.dumps({"erro_api_geo": type(e).__name__}), flush=True)
            ok = False
            break
    resumo["enviados_api"] = enviados
    try:
        requests.post(
            f"{api_url}/api/robos/progresso",
            headers=headers,
            json={
                "frente": "G",
                "uf": uf,
                "estado": "erro" if not ok else (
                    "bloqueada" if (resumo.get("parou_por") or "").startswith(("rate_limit", "parado_ate")) else "ok"
                ),
                "fila": resumo.get("fila", 0),
                "feitos": resumo.get("processados", 0),
                "achados": resumo.get("melhorados", 0),
                "erros": resumo.get("erros", 0),
                "detalhe": f"Nominatim {uf}: {resumo.get('melhorados', 0)} melhorados, {resumo.get('acertos_cache', 0)} cache",
            },
            timeout=15,
            allow_redirects=False,
        )
    except requests.RequestException:
        pass
    return ok


def _municipios() -> dict[int, str]:
    ref_path = Path(__file__).resolve().parents[3] / "data" / "ref" / "municipios.json"
    if not ref_path.exists():
        return {}
    bruto = json.loads(ref_path.read_text(encoding="utf-8"))
    nomes = {int(x["tom"]): x["nome"] for x in bruto if x.get("tom") is not None}
    for x in bruto:
        if x.get("ibge") is not None and x.get("nome"):
            nomes[int(x["ibge"])] = x["nome"]
    return nomes


class _Candidato:
    """Entrada do heap: o pior candidato selecionado fica no topo."""

    __slots__ = ("ordem", "dados")

    def __init__(self, ordem: tuple[int, int, int, str], dados: tuple):
        self.ordem = ordem
        self.dados = dados

    def __lt__(self, outro: "_Candidato") -> bool:
        return self.ordem > outro.ordem


def ler_fila_cifrada(
    binario: Path,
    indice: Path,
    *,
    versao: str,
    uf: str,
    chave: bytes,
    limite: int,
    enriquecidos: dict[str, int],
    feitos: set[str],
) -> pd.DataFrame:
    """Lê privado-UF bloco a bloco e guarda só as melhores empresas da fila.

    SP tem quase 5 milhões de empresas: carregar tudo em memória de uma vez derruba o runner.
    As colunas e a chave são as mesmas de de_privado.ler_uf.
    Mesma ordem de selecionar_fila: grupo, maior qualidade do enriquecimento, maior score do lead e CNPJ.
    enriquecidos mapeia CNPJ -> qualidade; qualidade 0 fica nos grupos 2 e 3.
    """
    import numpy as np
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    lim = max(1, min(LIMITE_MAX, int(limite)))
    aes = AESGCM(chave)
    off = np.frombuffer(de_privado._abrir(aes, indice.read_bytes(), f"{versao}/{uf}/indice"), dtype="<u4")
    if not len(off) or int(off[-1]) != binario.stat().st_size:
        raise SystemExit(f"{uf}: tamanho do bin difere do índice.")
    municipios = _municipios()
    heap: list[_Candidato] = []
    with binario.open("rb") as f:
        for b in range(len(off) - 1):
            f.seek(int(off[b]))
            bloco = f.read(int(off[b + 1]) - int(off[b]))
            texto = de_privado._abrir(aes, bloco, f"{versao}/{uf}/{b}").decode()
            for n, line in enumerate(texto.split("\n")):
                if not line:
                    continue
                c = line.split("\t")
                if len(c) != 29:
                    raise SystemExit(f"{uf} bloco {b} linha {n}: {len(c)} colunas")
                # Mesma regra de selecionar_fila: pessoa natural (2135) fica fora desta fila.
                if c[10] == "1":
                    continue
                nivel = int(c[25] or 0)
                if nivel in (1, 2) or (not c[13] and not _cep_limpo(c[15])):
                    continue
                bruto = c[0]
                empresa = bruto if _CNPJ_DIRETO.fullmatch(bruto) else _cnpj.limpar(bruto)
                if not empresa or empresa in feitos:
                    continue
                score = int(c[26] or 0)
                qualidade = max(0, int(enriquecidos.get(empresa, 0)))
                tier = 1 if qualidade > 0 else (2 if nivel == 0 or nivel >= 3 else 3)
                ordem = (tier, -qualidade, -score, empresa)
                if len(heap) < lim:
                    heapq.heappush(heap, _Candidato(ordem, tuple(c)))
                elif ordem < heap[0].ordem:
                    heapq.heapreplace(heap, _Candidato(ordem, tuple(c)))
    rows = []
    for cand in sorted(heap, key=lambda x: x.ordem):
        c = cand.dados
        mun = int(c[11] or 0)
        rows.append({
            "cnpj": cand.ordem[-1],
            "uf": uf,
            "pn": c[10] == "1",
            "municipio": mun,
            "municipio_nome": municipios.get(mun, ""),
            "bairro": c[12] or None,
            "logradouro": c[13] or None,
            "numero": c[14] or None,
            "cep": c[15] or None,
            "nivel": int(c[25] or 0),
            "score": int(c[26] or 0),
        })
    return pd.DataFrame(rows, columns=[
        "cnpj", "uf", "pn", "municipio", "municipio_nome", "bairro", "logradouro", "numero", "cep", "nivel", "score",
    ])


def _publicar_na_api(dep: Deposito, estado: dict[str, Any], resumo: dict[str, Any], uf: str) -> bool:
    pendentes = list(estado.get("pendentes_api") or [])
    total = 0

    def confirmar(n: int) -> None:
        nonlocal total
        total += n

    ok = enviar_geo_api(geo_vazio(), resumo, uf, pendentes=pendentes, confirmar=confirmar)
    if pendentes and total:
        estado["pendentes_api"] = pendentes[total:]
        _gravar_estado(dep, estado)
    return ok


def main(argv: list[str] | None = None) -> int:
    """Geocodifica um lote, priorizando maior qualidade do enriquecimento e, depois, maior score do lead."""
    ap = argparse.ArgumentParser(description="Geocodificação lenta via OSM Nominatim (<= 1 req/s)")
    ap.add_argument("--uf", default="", help="UF de 2 letras; vazio usa rodízio diário")
    ap.add_argument("--limite", type=int, default=int(os.environ.get("NOMINATIM_LIMITE", LIMITE_PADRAO)))
    ap.add_argument(
        "--versao",
        default=os.environ.get("GEOMARKET_VERSAO") or os.environ.get("GEOMARKET_MES") or "2026-11",
    )
    ap.add_argument("--privado-dir", default="", help="Pasta local com privado-UF.bin/indice (só leitura, sem enviar)")
    args = ap.parse_args(argv)

    uf = args.uf.strip().upper() or ufs_rodizio_geo(1)[0]
    if uf not in UFS:
        raise SystemExit("UF inválida.")

    from geomarket.publicar import MANIFESTO, Release

    repo_dados = os.environ.get("GEOMARKET_REPO_DADOS", "").strip()
    # Os workflows de enriquecimento passam DADOS_TOKEN como GITHUB_DATA_TOKEN.
    token_dados = (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip()
    chave = de_privado.chave_de_env()

    dep: Deposito | None = None
    enriq_cnpjs: dict[str, int] = {}
    if args.privado_dir:
        pdir = Path(args.privado_dir)
        estado = estado_vazio()
        cache_df = cache_vazio()
        geo_antigo = geo_vazio()
        fila = ler_fila_cifrada(
            pdir / f"privado-{uf}.bin", pdir / f"privado-{uf}.indice",
            versao=args.versao, uf=uf, chave=chave, limite=args.limite, enriquecidos={}, feitos=set(),
        )
    else:
        if not repo_dados or not token_dados:
            raise SystemExit("GEOMARKET_REPO_DADOS e DADOS_TOKEN são obrigatórios sem --privado-dir.")
        if not os.environ.get("GEOMARKET_API_URL", "").strip() or not os.environ.get("ROBO_TOKEN", "").strip():
            raise SystemExit("GEOMARKET_API_URL e ROBO_TOKEN são obrigatórios sem --privado-dir.")

        # Cache, coordenadas e estado ficam na release privada "enriquecimento".
        rel_geo = Release(repo_dados, token_dados, ETIQUETA)
        rel_geo.exigir_privado()
        if not rel_geo.abrir(criar=True):
            raise SystemExit(f"A release {ETIQUETA} não existe.")
        dep = Deposito(rel_geo, chave)
        _recuperar_arquivos(dep)
        estado = _ler_estado(dep)
        hoje = _hoje_utc()
        parou = None
        if estado.get("parado_ate") and str(estado["parado_ate"]) >= hoje:
            parou = f"parado_ate:{estado['parado_ate']}"
        elif estado.get("dia") == hoje and int(estado.get("consultas") or 0) >= TETO_DIARIO:
            parou = "teto_diario"
        if parou:
            # Sem consultar o Nominatim; só reenvia o que ficou pendente na API.
            api_ok = True
            if estado.get("pendentes_api"):
                api_ok = _publicar_na_api(
                    dep, estado,
                    {"fila": 0, "processados": 0, "melhorados": 0, "acertos_cache": 0, "erros": 0, "parou_por": parou},
                    uf,
                )
            print(json.dumps({"uf": uf, "processados": 0, "melhorados": 0, "erros": 0, "erro_429": 0,
                              "acertos_cache": 0, "parou_por": parou, "fila_so_niveis_3_a_5": True,
                              "reducao_esperada_nivel2_dia": REDUCAO_ESPERADA_NIVEL2_DIA}, ensure_ascii=False), flush=True)
            return 0 if api_ok else 1

        cache_df = _ler_parquet_cifrado(dep, CACHE_ARQUIVO, "nominatim/cache")
        geo_antigo = _ler_parquet_cifrado(dep, GEO_ATUAL_ARQUIVO, "nominatim/geo")
        atual_df = dep.atual()
        enriq_cnpjs = calcular_qualidade(atual_df)
        del atual_df

        feitos = set(map(str, estado.get("empresas_feitas") or []))
        if geo_antigo is not None and not geo_antigo.empty:
            feitos.update(geo_antigo["cnpj"].astype(str))

        # A base vendável vem da release dados-<versao>, só em arquivos temporários cifrados.
        rel = Release(repo_dados, token_dados, f"dados-{args.versao}")
        if not rel.abrir(criar=False):
            raise SystemExit(f"A release dados-{args.versao} não existe.")
        if MANIFESTO not in rel.arquivos:
            raise SystemExit(f"A release dados-{args.versao} está incompleta (sem manifesto).")
        with tempfile.TemporaryDirectory() as t:
            binario = Path(t) / f"privado-{uf}.bin"
            indice = Path(t) / f"privado-{uf}.indice"
            for p in (binario, indice):
                if p.name not in rel.arquivos:
                    raise SystemExit(f"Falta {p.name} na release dados-{args.versao}.")
                rel.trazer(p.name, p)
            fila = ler_fila_cifrada(
                binario, indice, versao=args.versao, uf=uf, chave=chave, limite=args.limite,
                enriquecidos=enriq_cnpjs, feitos=feitos,
            )

    concluidas: set[str] = set()
    novos_df, cache_out, resumo = geocodificar_lote(fila, cache_df, estado=estado, concluidas=concluidas)

    api_ok = True
    if dep is not None:
        # Primeiro grava tudo cifrado. Se a API falhar, o que ficou pendente vai na próxima execução.
        if not cache_out.empty:
            _gravar_parquet_cifrado(dep, CACHE_ARQUIVO, "nominatim/cache", cache_out)
        geo_final = mesclar_geo(geo_antigo, novos_df)
        if not geo_final.empty:
            _gravar_parquet_cifrado(dep, GEO_ATUAL_ARQUIVO, "nominatim/geo", geo_final)
        estado["empresas_feitas"] = sorted(set(map(str, estado.get("empresas_feitas") or [])) | concluidas)
        pendentes = {it["cnpj"]: it for it in (estado.get("pendentes_api") or [])}
        for it in _itens_api(novos_df):
            pendentes[it["cnpj"]] = it
        estado["pendentes_api"] = list(pendentes.values())
        _gravar_estado(dep, estado)
        api_ok = _publicar_na_api(dep, estado, resumo, uf)

    # Logs públicos: apenas contadores agregados (sem endereços, CNPJs, coordenadas ou respostas do Nominatim).
    print(json.dumps({
        "uf": uf,
        "processados": resumo["processados"],
        "melhorados": resumo["melhorados"],
        "erros": resumo["erros"],
        "erro_429": resumo["erro_429"],
        "acertos_cache": resumo["acertos_cache"],
        "enviados_api": resumo.get("enviados_api", 0),
        "parou_por": resumo["parou_por"],
        "fila_so_niveis_3_a_5": True,
        "reducao_esperada_nivel2_dia": REDUCAO_ESPERADA_NIVEL2_DIA,
    }, ensure_ascii=False), flush=True)
    return 0 if api_ok else 1


def executar() -> int:
    """Entrada do Actions: em caso de erro, mostra só o tipo e onde ocorreu, nunca a mensagem com dados."""
    try:
        return main()
    except SystemExit as e:
        # Release._pedir inclui um trecho da resposta do GitHub; corta para não publicar conteúdo.
        if isinstance(e.code, str):
            msg = e.code
            m = re.match(r"GitHub respondeu (\d+)", msg)
            print(json.dumps({"erro": "SystemExit", **({"github_status": int(m.group(1))} if m else {})}), file=sys.stderr, flush=True)
            if not m:
                print(msg, file=sys.stderr, flush=True)
            return 1
        raise
    except Exception as e:
        import traceback

        quadros = [
            f"{Path(fr.filename).name}:{fr.lineno}:{fr.name}"
            for fr in traceback.extract_tb(e.__traceback__)
        ]
        print(json.dumps({"erro": type(e).__name__, "onde": quadros}), file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(executar())
