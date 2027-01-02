"""Geocodificador offline próprio ("nosso Nominatim"): CNEFE 2022 + OpenStreetMap (Geofabrik) + IBGE.

Processa um extrato regional .osm.pbf da Geofabrik em streaming (pyosmium) filtrando pela
caixa geográfica da UF, gerando índices compactos em Parquet:
  - osm_enderecos_<UF>.parquet (addr:street + addr:housenumber)
  - osm_ruas_<UF>.parquet      (highway=* com name=*)
  - osm_pois_<UF>.parquet      (POIs comerciais com name, website, phone, opening_hours, cuisine...)

Cascata de geocodificação (DuckDB):
  1. CNEFE 2022 exato / vizinho <= 200 m (nível 1 - rooftop)
  2. OSM addr:housenumber (nível 1 - rooftop)
  3. CNEFE / OSM interpolação ou centroide de rua (nível 2 - rua)
  4. Centroide de CEP (nível 3 - cep)
  5. Centroide de bairro (nível 4 - bairro) — teto obrigatório para natureza 2135 (EI)
  6. Município (nível 5) — somente quem fica em nível >= 3 entra na fila do Nominatim como último fallback.

Regras:
  - Natureza 2135 (Empresário Individual) nunca recebe nível 1, 2 ou 3 (teto: bairro).
  - MEI é excluído da base vendável.
  - Crédito obrigatório: IBGE (CNEFE, Censo 2022) e © OpenStreetMap contributors (ODbL).
"""

from __future__ import annotations

import math
import re
import unicodedata
from pathlib import Path
from typing import Any

import duckdb
import pandas as pd

from geomarket import geo
from geomarket.enriquecimento import cnefe as _cnefe

CREDITOS_GEO = "Dados de localização: IBGE (CNEFE, Censo 2022) e © OpenStreetMap contributors (ODbL)"

GEOFABRIK_BASE = "https://download.geofabrik.de/south-america/brazil"

REGIAO_POR_UF: dict[str, str] = {
    "AC": "norte", "AM": "norte", "AP": "norte", "PA": "norte", "RO": "norte", "RR": "norte", "TO": "norte",
    "AL": "nordeste", "BA": "nordeste", "CE": "nordeste", "MA": "nordeste", "PB": "nordeste",
    "PE": "nordeste", "PI": "nordeste", "RN": "nordeste", "SE": "nordeste",
    "DF": "centro-oeste", "GO": "centro-oeste", "MS": "centro-oeste", "MT": "centro-oeste",
    "ES": "sudeste", "MG": "sudeste", "RJ": "sudeste", "SP": "sudeste",
    "PR": "sul", "RS": "sul", "SC": "sul",
}

# Caixas geográficas aproximadas (south, west, north, east) com margem de ~0.15 grau.
UF_BBOX: dict[str, tuple[float, float, float, float]] = {
    "AC": (-11.30, -74.15, -7.00, -66.50),
    "AL": (-10.65, -38.40, -8.70, -35.05),
    "AM": (-9.95, -73.95, 2.40, -55.95),
    "AP": (-1.35, -55.00, 4.60, -49.75),
    "BA": (-18.50, -46.75, -8.40, -37.20),
    "CE": (-8.00, -41.55, -2.65, -37.15),
    "DF": (-16.20, -48.40, -15.35, -47.20),
    "ES": (-21.45, -41.95, -17.75, -39.55),
    "GO": (-19.65, -53.40, -12.25, -45.80),
    "MA": (-10.40, -48.90, -0.95, -41.70),
    "MG": (-23.05, -51.20, -14.10, -39.75),
    "MS": (-24.20, -58.30, -17.05, -50.80),
    "MT": (-18.20, -61.80, -7.25, -50.10),
    "PA": (-10.00, -59.05, 2.75, -45.95),
    "PB": (-8.45, -38.95, -5.90, -34.65),
    "PE": (-9.65, -41.50, -7.05, -34.70),
    "PI": (-11.10, -46.15, -2.60, -40.25),
    "PR": (-26.85, -54.75, -22.40, -47.90),
    "RJ": (-23.50, -45.05, -20.65, -40.85),
    "RN": (-7.10, -38.75, -4.70, -34.85),
    "RO": (-13.85, -66.95, -7.85, -59.65),
    "RR": (-1.75, -64.95, 5.40, -58.75),
    "RS": (-33.90, -57.80, -26.95, -49.55),
    "SC": (-29.50, -53.95, -25.80, -48.20),
    "SE": (-11.70, -38.35, -9.40, -36.25),
    "SP": (-25.45, -53.25, -19.65, -44.05),
    "TO": (-13.60, -50.90, -5.05, -45.60),
}

PRECISAO_NOME = {1: "rooftop", 2: "rua", 3: "cep", 4: "bairro", 5: "municipio"}

_POI_CHAVES = ("amenity", "shop", "craft", "office", "tourism", "healthcare", "leisure")
_FECHADO_PREFIXOS = ("disused:", "abandoned:", "was:", "razed:")

_TIPOS_RE = re.compile(
    r"^(RUA|R|AVENIDA|AV|TRAVESSA|TV|TRV|ALAMEDA|AL|ESTRADA|EST|RODOVIA|ROD|PRACA|PCA|LARGO|LGO|BECO|BC|VIELA|VL|LADEIRA|LAD|CONJUNTO|CJ|QUADRA|QD|RAMAL|VIA|SERVIDAO)\b\s*"
)
_LIGACAO_RE = re.compile(r"\b(DE|DA|DO|DAS|DOS|E|D)\b")
_NAO_ALNUM_RE = re.compile(r"[^A-Z0-9 ]+")
_ESPACOS_RE = re.compile(r"\s+")
_SO_DIGITOS_RE = re.compile(r"\D+")


def url_geofabrik_uf(uf: str) -> str:
    regiao = REGIAO_POR_UF[uf.upper()]
    return f"{GEOFABRIK_BASE}/{regiao}-latest.osm.pbf"


def normalizar_texto(texto: Any) -> str:
    if texto is None or (isinstance(texto, float) and math.isnan(texto)):
        return ""
    s = unicodedata.normalize("NFKD", str(texto)).encode("ascii", "ignore").decode("ascii")
    s = _NAO_ALNUM_RE.sub(" ", s.upper()).strip()
    return _ESPACOS_RE.sub(" ", s)


def normalizar_logradouro(texto: Any) -> str:
    s = normalizar_texto(texto)
    if not s:
        return ""
    s = _TIPOS_RE.sub("", s).strip()
    s = _LIGACAO_RE.sub(" ", s)
    return _ESPACOS_RE.sub(" ", s).strip()


def normalizar_numero(texto: Any) -> int | None:
    if texto is None or (isinstance(texto, float) and math.isnan(texto)):
        return None
    dig = _SO_DIGITOS_RE.sub("", str(texto))
    if not dig:
        return None
    try:
        n = int(dig)
        return n if 0 < n < 1_000_000 else None
    except ValueError:
        return None


def normalizar_cep(texto: Any) -> str:
    if texto is None or (isinstance(texto, float) and math.isnan(texto)):
        return ""
    dig = _SO_DIGITOS_RE.sub("", str(texto))
    return dig if len(dig) == 8 else ""


def _dentro_bbox(lat: float, lon: float, bbox: tuple[float, float, float, float]) -> bool:
    south, west, north, east = bbox
    return south <= lat <= north and west <= lon <= east


def extrair_osm_uf(
    pbf_path: Path,
    uf: str,
    pasta_saida: Path,
    bbox: tuple[float, float, float, float] | None = None,
) -> dict[str, Any]:
    """Lê um extrato .osm.pbf em streaming (pyosmium) e gera Parquets de endereços, ruas e POIs para a UF.

    Usa locations=True apenas em memória local do pyosmium (sparse array), mantendo baixo uso de RAM
    mesmo em extratos regionais grandes como Sudeste (~829 MB).
    """
    import osmium

    uf = uf.upper()
    caixa = bbox or UF_BBOX[uf]
    pasta_saida.mkdir(parents=True, exist_ok=True)

    enderecos: list[dict[str, Any]] = []
    ruas: list[dict[str, Any]] = []
    pois: list[dict[str, Any]] = []

    class _Coletor(osmium.SimpleHandler):
        def _extrair_tags(self, osm_id: int, osm_tipo: str, lat: float, lon: float, tags: Any) -> None:
            if not _dentro_bbox(lat, lon, caixa):
                return

            # 1) Endereços com addr:street + addr:housenumber
            rua_raw = tags.get("addr:street")
            num_raw = tags.get("addr:housenumber")
            if rua_raw and num_raw:
                log_norm = normalizar_logradouro(rua_raw)
                num = normalizar_numero(num_raw)
                if log_norm and num is not None:
                    enderecos.append({
                        "osm_id": osm_id,
                        "osm_tipo": osm_tipo,
                        "logradouro_norm": log_norm,
                        "numero": num,
                        "cep": normalizar_cep(tags.get("addr:postcode")),
                        "municipio_norm": normalizar_texto(tags.get("addr:city")),
                        "bairro_norm": normalizar_texto(tags.get("addr:suburb") or tags.get("addr:neighbourhood")),
                        "lat": round(lat, 6),
                        "lon": round(lon, 6),
                    })

            # 2) POIs comerciais com name + categoria comercial (ou disused/abandoned)
            nome = tags.get("name")
            if not nome:
                return
            categoria = None
            fechado_osm = False
            for k in _POI_CHAVES:
                v = tags.get(k)
                if v:
                    categoria = f"{k}:{v}"
                    break
            if categoria is None:
                for pref in _FECHADO_PREFIXOS:
                    for k in _POI_CHAVES:
                        v = tags.get(f"{pref}{k}")
                        if v:
                            categoria = f"{k}:{v}"
                            fechado_osm = True
                            break
                    if categoria:
                        break
            if categoria:
                website = tags.get("website") or tags.get("contact:website") or tags.get("url") or ""
                phone = tags.get("phone") or tags.get("contact:phone") or tags.get("contact:whatsapp") or ""
                instagram = tags.get("contact:instagram") or tags.get("instagram") or ""
                pois.append({
                    "osm_id": osm_id,
                    "osm_tipo": osm_tipo,
                    "categoria": categoria,
                    "nome": str(nome)[:160],
                    "nome_norm": normalizar_texto(nome),
                    "lat": round(lat, 6),
                    "lon": round(lon, 6),
                    "logradouro_norm": normalizar_logradouro(rua_raw) if rua_raw else "",
                    "numero": normalizar_numero(num_raw) if num_raw else None,
                    "cep": normalizar_cep(tags.get("addr:postcode")),
                    "municipio_norm": normalizar_texto(tags.get("addr:city")),
                    "website": str(website)[:300],
                    "phone": str(phone)[:60],
                    "opening_hours": str(tags.get("opening_hours") or "")[:160],
                    "cuisine": str(tags.get("cuisine") or "")[:120],
                    "instagram": str(instagram)[:160],
                    "delivery": str(tags.get("delivery") or "")[:30],
                    "takeaway": str(tags.get("takeaway") or "")[:30],
                    "fechado_osm": fechado_osm,
                })

        def node(self, n: Any) -> None:
            if not n.tags or not n.location.valid():
                return
            self._extrair_tags(n.id, "node", n.location.lat, n.location.lon, n.tags)

        def way(self, w: Any) -> None:
            if not w.tags:
                return
            hw = w.tags.get("highway")
            tem_addr = bool(w.tags.get("addr:street") and w.tags.get("addr:housenumber"))
            tem_nome = bool(w.tags.get("name"))
            if not (hw and tem_nome) and not tem_addr and not tem_nome:
                return

            lats: list[float] = []
            lons: list[float] = []
            for nd in w.nodes:
                if nd.location.valid():
                    lats.append(nd.location.lat)
                    lons.append(nd.location.lon)
            if not lats:
                return

            lat_c = sum(lats) / len(lats)
            lon_c = sum(lons) / len(lons)
            if not _dentro_bbox(lat_c, lon_c, caixa):
                return

            if hw and tem_nome:
                log_norm = normalizar_logradouro(w.tags.get("name"))
                if log_norm:
                    abertura = (max(lats) - min(lats)) + (max(lons) - min(lons))
                    ruas.append({
                        "osm_id": w.id,
                        "logradouro_norm": log_norm,
                        "cep": normalizar_cep(w.tags.get("postal_code") or w.tags.get("addr:postcode")),
                        "municipio_norm": normalizar_texto(w.tags.get("addr:city")),
                        "lat": round(lat_c, 6),
                        "lon": round(lon_c, 6),
                        "abertura": round(abertura, 6),
                    })

            if tem_addr or tem_nome:
                self._extrair_tags(w.id, "way", lat_c, lon_c, w.tags)

    coletor = _Coletor()
    coletor.apply_file(str(pbf_path), locations=True)

    arq_end = pasta_saida / f"osm_enderecos_{uf}.parquet"
    arq_ruas = pasta_saida / f"osm_ruas_{uf}.parquet"
    arq_pois = pasta_saida / f"osm_pois_{uf}.parquet"

    col_end = ["osm_id", "osm_tipo", "logradouro_norm", "numero", "cep", "municipio_norm", "bairro_norm", "lat", "lon"]
    col_ruas = ["osm_id", "logradouro_norm", "cep", "municipio_norm", "lat", "lon", "abertura"]
    col_pois = [
        "osm_id", "osm_tipo", "categoria", "nome", "nome_norm", "lat", "lon",
        "logradouro_norm", "numero", "cep", "municipio_norm", "website", "phone",
        "opening_hours", "cuisine", "instagram", "delivery", "takeaway", "fechado_osm",
    ]

    df_end = pd.DataFrame(enderecos, columns=col_end) if enderecos else pd.DataFrame(columns=col_end)
    df_ruas = pd.DataFrame(ruas, columns=col_ruas) if ruas else pd.DataFrame(columns=col_ruas)
    df_pois = pd.DataFrame(pois, columns=col_pois) if pois else pd.DataFrame(columns=col_pois)

    df_end.to_parquet(arq_end, index=False)
    df_ruas.to_parquet(arq_ruas, index=False)
    df_pois.to_parquet(arq_pois, index=False)

    return {
        "uf": uf,
        "enderecos": len(df_end),
        "ruas": len(df_ruas),
        "pois": len(df_pois),
        "arq_enderecos": arq_end,
        "arq_ruas": arq_ruas,
        "arq_pois": arq_pois,
    }


def _filtrar_mei(empresas: pd.DataFrame) -> pd.DataFrame:
    """Exclui MEI da base vendável caso a coluna 'mei' ou 'porte' indique MEI."""
    df = empresas.copy()
    if "mei" in df.columns:
        df = df[~df["mei"].fillna(False).astype(bool)]
    if "porte" in df.columns:
        df = df[df["porte"].fillna("").astype(str).str.upper() != "MEI"]
    return df.reset_index(drop=True)


def _eh_2135_series(df: pd.DataFrame) -> pd.Series:
    mask = pd.Series(False, index=df.index)
    if "pn" in df.columns:
        mask = mask | df["pn"].fillna(False).apply(
            lambda v: v is True or str(v).strip().lower() in ("1", "true", "sim", "2135")
        )
    if "natureza" in df.columns:
        mask = mask | (df["natureza"].fillna("").astype(str).str.strip() == "2135")
    return mask


def geocodificar_cascata(
    con: duckdb.DuckDBPyConnection,
    empresas: pd.DataFrame,
    cnefe_parquet: Path | None = None,
    osm_enderecos_parquet: Path | None = None,
    osm_ruas_parquet: Path | None = None,
    fuzzy: bool = True,
) -> pd.DataFrame:
    """Executa a cascata completa CNEFE -> OSM endereço -> OSM interpolação/rua -> CEP -> bairro -> município.

    Garantias:
      - MEI é excluído.
      - Natureza 2135 nunca recebe nível 1, 2 ou 3 (teto: bairro / nível 4).
      - Só melhora (nunca piora o nível já obtido em etapa anterior).
    """
    base = _filtrar_mei(empresas)
    if base.empty:
        return pd.DataFrame(columns=["cnpj", "lat", "lon", "nivel", "precisao", "metodo", "fonte", "candidato_nominatim"])

    eh_2135 = _eh_2135_series(base)

    # Etapa 1: CNEFE 2022 (se disponível)
    if cnefe_parquet is not None and Path(cnefe_parquet).exists():
        _cnefe.carregar_cnefe(con, Path(cnefe_parquet))
        res = _cnefe.geocodificar(con, base, fuzzy=fuzzy)
        res = res.rename(columns={"lat": "lat_c", "lon": "lon_c", "nivel": "nivel_c", "metodo": "metodo_c"})
        df = base.merge(res[["cnpj", "lat_c", "lon_c", "nivel_c", "metodo_c"]], on="cnpj", how="left")
    else:
        df = base.copy()
        df["lat_c"] = pd.NA
        df["lon_c"] = pd.NA
        df["nivel_c"] = pd.NA
        df["metodo_c"] = pd.NA

    # Estado atual consolidado (combinando CNEFE com coordenada base existente se melhor)
    lat_base = pd.to_numeric(df["lat"], errors="coerce") if "lat" in df.columns else pd.Series(float("nan"), index=df.index)
    lon_base = pd.to_numeric(df["lon"], errors="coerce") if "lon" in df.columns else pd.Series(float("nan"), index=df.index)
    nivel_base = pd.to_numeric(df["nivel"], errors="coerce") if "nivel" in df.columns else pd.Series(5, index=df.index)
    nivel_base = nivel_base.fillna(5).astype(int)

    lat_cur = pd.to_numeric(df["lat_c"], errors="coerce")
    lon_cur = pd.to_numeric(df["lon_c"], errors="coerce")
    nivel_cur = pd.to_numeric(df["nivel_c"], errors="coerce")
    metodo_cur = df["metodo_c"].fillna("").astype(str)
    fonte_cur = pd.Series("base", index=df.index)

    usar_cnefe = nivel_cur.notna() & lat_cur.notna() & lon_cur.notna()
    fonte_cur = fonte_cur.where(~usar_cnefe, "cnefe")
    lat_out = lat_cur.where(usar_cnefe, lat_base)
    lon_out = lon_cur.where(usar_cnefe, lon_base)
    nivel_out = nivel_cur.where(usar_cnefe, nivel_base).fillna(5).astype(int)
    metodo_out = metodo_cur.where(usar_cnefe, "base")

    # Etapa 2 & 3: OSM (apenas para PJ != 2135 ainda com nivel >= 2)
    tem_osm_end = osm_enderecos_parquet is not None and Path(osm_enderecos_parquet).exists()
    tem_osm_ruas = osm_ruas_parquet is not None and Path(osm_ruas_parquet).exists()

    if tem_osm_end or tem_osm_ruas:
        cand = pd.DataFrame({
            "idx": df.index,
            "cnpj": df["cnpj"].astype(str),
            "eh_2135": eh_2135.values,
            "nivel_atual": nivel_out.values,
            "lat_ref": lat_out.values,
            "lon_ref": lon_out.values,
            "logradouro_norm": [normalizar_logradouro(x) for x in df.get("logradouro", pd.Series("", index=df.index))],
            "numero": [normalizar_numero(x) for x in df.get("numero", pd.Series(None, index=df.index))],
            "cep": [normalizar_cep(x) for x in df.get("cep", pd.Series("", index=df.index))],
        })
        # Só PJ (nunca 2135) com logradouro preenchido e nivel >= 2
        pendentes = cand[(~cand["eh_2135"]) & (cand["logradouro_norm"] != "") & (cand["nivel_atual"] >= 2)]

        if not pendentes.empty:
            con.register("_pend_osm", pendentes)

            # 2a) OSM addr:housenumber exato (nível 1 - rooftop)
            if tem_osm_end:
                con.execute(f"CREATE OR REPLACE TEMP VIEW _osm_end AS SELECT * FROM read_parquet('{Path(osm_enderecos_parquet).as_posix()}')")
                # Primeiro tenta com CEP igual; depois por logradouro + numero + proximidade ao ponto base (<= 0.30 grau ~ 33 km)
                hits_end = con.execute("""
                    WITH agg_cep AS (
                        SELECT logradouro_norm, numero, cep,
                               MEDIAN(lat) AS lat, MEDIAN(lon) AS lon,
                               (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) AS abertura
                        FROM _osm_end
                        WHERE cep <> ''
                        GROUP BY 1, 2, 3
                        HAVING (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) <= 0.01
                    ),
                    agg_rua AS (
                        SELECT logradouro_norm, numero,
                               MEDIAN(lat) AS lat, MEDIAN(lon) AS lon,
                               (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) AS abertura
                        FROM _osm_end
                        GROUP BY 1, 2
                        HAVING (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) <= 0.01
                    ),
                    m_cep AS (
                        SELECT p.idx, a.lat, a.lon, 'osm_endereco_cep' AS metodo
                        FROM _pend_osm p
                        JOIN agg_cep a
                          ON p.logradouro_norm = a.logradouro_norm
                         AND p.numero = a.numero
                         AND p.cep <> '' AND p.cep = a.cep
                        WHERE p.numero IS NOT NULL
                    ),
                    m_prox AS (
                        SELECT p.idx, a.lat, a.lon, 'osm_endereco' AS metodo
                        FROM _pend_osm p
                        JOIN agg_rua a
                          ON p.logradouro_norm = a.logradouro_norm
                         AND p.numero = a.numero
                        WHERE p.numero IS NOT NULL
                          AND p.idx NOT IN (SELECT idx FROM m_cep)
                          AND (p.lat_ref IS NULL OR (ABS(p.lat_ref - a.lat) <= 0.30 AND ABS(p.lon_ref - a.lon) <= 0.30))
                    )
                    SELECT * FROM m_cep
                    UNION ALL
                    SELECT * FROM m_prox
                """).df()

                if not hits_end.empty:
                    for row in hits_end.itertuples(index=False):
                        i = int(row.idx)
                        if nivel_out.iat[i] > 1:
                            lat_out.iat[i] = float(row.lat)
                            lon_out.iat[i] = float(row.lon)
                            nivel_out.iat[i] = 1
                            metodo_out.iat[i] = str(row.metodo)
                            fonte_cur.iat[i] = "osm_endereco"

            # 2b) OSM interpolação de endereço (nível 2) + centroide de rua (nível 2) para quem segue em nível >= 3
            pend_rua = cand[(~cand["eh_2135"]) & (cand["logradouro_norm"] != "") & (nivel_out.values >= 3)]
            if not pend_rua.empty:
                con.register("_pend_rua", pend_rua)

                if tem_osm_end:
                    hits_interp = con.execute("""
                        WITH stats_rua AS (
                            SELECT logradouro_norm,
                                   MIN(numero) AS n_min, MAX(numero) AS n_max,
                                   COUNT(DISTINCT numero) AS qtd,
                                   (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) AS abertura
                            FROM _osm_end
                            GROUP BY 1
                            HAVING COUNT(DISTINCT numero) >= 2
                               AND (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) <= 0.02
                        ),
                        viz AS (
                            SELECT p.idx,
                                   e.numero AS num_e, e.lat, e.lon,
                                   ABS(e.numero - p.numero) AS dist_n,
                                   ROW_NUMBER() OVER (PARTITION BY p.idx ORDER BY ABS(e.numero - p.numero)) AS rn
                            FROM _pend_rua p
                            JOIN stats_rua s ON p.logradouro_norm = s.logradouro_norm
                            JOIN _osm_end e ON p.logradouro_norm = e.logradouro_norm
                            WHERE p.numero IS NOT NULL
                              AND p.numero BETWEEN s.n_min AND s.n_max
                              AND (p.lat_ref IS NULL OR (ABS(p.lat_ref - e.lat) <= 0.30 AND ABS(p.lon_ref - e.lon) <= 0.30))
                        )
                        SELECT idx, AVG(lat) AS lat, AVG(lon) AS lon, 'osm_interpolacao' AS metodo
                        FROM viz
                        WHERE rn <= 2
                        GROUP BY idx
                    """).df()

                    if not hits_interp.empty:
                        for row in hits_interp.itertuples(index=False):
                            i = int(row.idx)
                            if nivel_out.iat[i] > 2:
                                lat_out.iat[i] = float(row.lat)
                                lon_out.iat[i] = float(row.lon)
                                nivel_out.iat[i] = 2
                                metodo_out.iat[i] = str(row.metodo)
                                fonte_cur.iat[i] = "osm_interpolacao"

                if tem_osm_ruas:
                    pend_rua2 = cand[(~cand["eh_2135"]) & (cand["logradouro_norm"] != "") & (nivel_out.values >= 3)]
                    if not pend_rua2.empty:
                        con.register("_pend_rua2", pend_rua2)
                        con.execute(f"CREATE OR REPLACE TEMP VIEW _osm_ruas AS SELECT * FROM read_parquet('{Path(osm_ruas_parquet).as_posix()}')")
                        hits_rua = con.execute("""
                            WITH agg AS (
                                SELECT logradouro_norm,
                                       MEDIAN(lat) AS lat, MEDIAN(lon) AS lon,
                                       (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) AS abertura
                                FROM _osm_ruas
                                GROUP BY 1
                                HAVING (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) <= 0.02
                            )
                            SELECT p.idx, a.lat, a.lon, 'osm_rua_centroide' AS metodo
                            FROM _pend_rua2 p
                            JOIN agg a ON p.logradouro_norm = a.logradouro_norm
                            WHERE p.lat_ref IS NULL OR (ABS(p.lat_ref - a.lat) <= 0.25 AND ABS(p.lon_ref - a.lon) <= 0.25)
                        """).df()

                        if not hits_rua.empty:
                            for row in hits_rua.itertuples(index=False):
                                i = int(row.idx)
                                if nivel_out.iat[i] > 2:
                                    lat_out.iat[i] = float(row.lat)
                                    lon_out.iat[i] = float(row.lon)
                                    nivel_out.iat[i] = 2
                                    metodo_out.iat[i] = str(row.metodo)
                                    fonte_cur.iat[i] = "osm_rua"

            # 2c) OSM CEP centroid (nível 3) para quem segue em nível >= 4
            if tem_osm_end:
                pend_cep = cand[(~cand["eh_2135"]) & (cand["cep"] != "") & (nivel_out.values >= 4)]
                if not pend_cep.empty:
                    con.register("_pend_cep", pend_cep)
                    hits_cep = con.execute("""
                        WITH agg_cep AS (
                            SELECT cep, MEDIAN(lat) AS lat, MEDIAN(lon) AS lon
                            FROM _osm_end
                            WHERE cep <> ''
                            GROUP BY 1
                            HAVING (MAX(lat) - MIN(lat)) + (MAX(lon) - MIN(lon)) <= 0.02
                        )
                        SELECT p.idx, a.lat, a.lon
                        FROM _pend_cep p
                        JOIN agg_cep a ON p.cep = a.cep
                    """).df()
                    if not hits_cep.empty:
                        for row in hits_cep.itertuples(index=False):
                            i = int(row.idx)
                            if nivel_out.iat[i] > 3:
                                lat_out.iat[i] = float(row.lat)
                                lon_out.iat[i] = float(row.lon)
                                nivel_out.iat[i] = 3
                                metodo_out.iat[i] = "osm_cep"
                                fonte_cur.iat[i] = "osm_cep"

    # Guarda obrigatória: natureza 2135 nunca pode ficar abaixo do nível 4 (bairro)
    viola_2135 = eh_2135 & (nivel_out < 4)
    if viola_2135.any():
        nivel_out = nivel_out.where(~viola_2135, 4)
        metodo_out = metodo_out.where(~viola_2135, "teto_2135_bairro")
        fonte_cur = fonte_cur.where(~viola_2135, "teto_2135")

    assert not (eh_2135 & (nivel_out < 4)).any(), "Violação de regra: natureza 2135 com precisão menor que bairro (nível 4)"

    out = pd.DataFrame({
        "cnpj": df["cnpj"].astype(str),
        "lat": lat_out,
        "lon": lon_out,
        "nivel": nivel_out.astype(int),
        "precisao": nivel_out.map(PRECISAO_NOME).fillna("municipio"),
        "metodo": metodo_out,
        "fonte": fonte_cur,
        "candidato_nominatim": (~eh_2135) & (nivel_out >= 3),
    })
    return out
