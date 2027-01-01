"""Geocodificação em massa e offline pelo CNEFE do Censo 2022 (IBGE), protótipo de avaliação.

Fonte: https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/
       Arquivos_CNEFE/CSV/UF/<codigo>_<UF>.zip (dados públicos do IBGE).

Cascata de casamento (empresa da Receita -> ponto do CNEFE), do mais preciso para o menos:
  1  exato        CEP + logradouro + número
  1  exato_mun    município + logradouro + número, quando esse endereço é compacto (< ~400 m)
  2  vizinho_cep  número mais próximo (<= 200) na mesma rua dentro do CEP
  2  vizinho_rua  número mais próximo (<= 200) na mesma rua do município (rua compacta) ou do mesmo bairro
  2  rua_cep      centro da rua dentro do CEP (rua compacta)
  2  rua_mun      centro da rua no município (rua compacta)
  2  aprox_cep    logradouro parecido (Jaro-Winkler >= 0,95) dentro do CEP, com número igual ou vizinho
  3  cep          centro dos pontos do CEP (CEP pequeno)
  4  bairro       centro dos pontos da localidade/bairro
  5  municipio    sem ponto

Regras de dados:
  - Natureza 2135 (empresário individual, pn=True): o endereço é residencial. Nunca usa logradouro/número,
    casa no máximo pelo bairro e o nível gravado nunca é melhor que 4.
  - A saída (CNPJ + coordenada) só pode ir para o fluxo privado cifrado.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

import duckdb
import pandas as pd

from geomarket import geo

NIVEL_METODO = {
    "exato": 1,
    "exato_mun": 1,
    "vizinho_cep": 2,
    "vizinho_rua": 2,
    "rua_cep": 2,
    "rua_mun": 2,
    "aprox_cep": 2,
    "cep": 3,
    "bairro": 4,
    "municipio": 5,
}
PRECISAO_NOME = {1: "rooftop", 2: "rua", 3: "cep", 4: "bairro", 5: "municipio"}
DIST_VIZINHO_MAX = 200
FUZZY_MIN = 0.95
# "abertura" = dispersão (p90 - p10) de lat + lon dos pontos; ~0,01 grau ~ 1,1 km.
ABERTURA_RUA_MUN = 0.05
ABERTURA_RUA_CEP = 0.02
ABERTURA_CEP = 0.01
ABERTURA_BAIRRO_RUA = 0.02


def conectar(memoria: str = "4GB", temp: Path | None = None) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute(f"SET memory_limit='{memoria}'")
    con.execute("SET threads=4")
    if temp is not None:
        temp.mkdir(parents=True, exist_ok=True)
        con.execute(f"SET temp_directory='{temp}'")
    con.execute(geo.macros())
    return con


def _csv_do_zip(zip_: Path, trabalho: Path) -> Path:
    with zipfile.ZipFile(zip_) as z:
        nomes = [n for n in z.namelist() if n.lower().endswith(".csv")]
        return Path(z.extract(nomes[0], trabalho))


def preparar_cnefe(con: duckdb.DuckDBPyConnection, origem: Path, destino: Path | None = None, trabalho: Path | None = None) -> int:
    """Lê o CSV (ou zip) do CNEFE de uma UF em streaming e grava um parquet enxuto, um registro por endereço."""
    origem = Path(origem)
    csv_ = origem
    temporario = False
    if origem.suffix.lower() == ".zip":
        csv_ = _csv_do_zip(origem, trabalho or origem.parent)
        temporario = True
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE cnefe AS
        SELECT mun, cep, rua, numero, bairro, setor, avg(lat) AS lat, avg(lon) AS lon, count(*)::INTEGER AS n,
               min(nv) AS nv
        FROM (
          SELECT COD_MUNICIPIO::INTEGER AS mun, try_cast(CEP AS INTEGER) AS cep,
            chave_rua(concat_ws(' ', NOM_TIPO_SEGLOGR, NOM_TITULO_SEGLOGR, NOM_SEGLOGR)) AS rua,
            coalesce(nullif(try_cast(NUM_ENDERECO AS INTEGER), 0),
              CASE WHEN NOM_COMP_ELEM1 IN ('LOTE', 'CASA') THEN nullif(try_cast(VAL_COMP_ELEM1 AS INTEGER), 0) END) AS numero,
            chave_bairro(DSC_LOCALIDADE) AS bairro, left(COD_SETOR, 15) AS setor,
            try_cast(LATITUDE AS DOUBLE) AS lat, try_cast(LONGITUDE AS DOUBLE) AS lon,
            try_cast(NV_GEO_COORD AS INTEGER) AS nv
          FROM read_csv('{csv_}', delim=';', header=true, all_varchar=true, quote='', escape='', strict_mode=false)
          WHERE try_cast(NV_GEO_COORD AS INTEGER) <= 4 AND try_cast(LATITUDE AS DOUBLE) IS NOT NULL
        )
        GROUP BY ALL
    """)
    if temporario:
        csv_.unlink(missing_ok=True)
    n = con.execute("SELECT count(*) FROM cnefe").fetchall()[0][0]
    if destino is not None:
        con.execute(f"COPY cnefe TO '{destino}' (FORMAT parquet, COMPRESSION zstd)")
    return int(n)


def carregar_cnefe(con: duckdb.DuckDBPyConnection, parquet: Path) -> None:
    con.execute(f"CREATE OR REPLACE TEMP TABLE cnefe AS SELECT * FROM read_parquet('{parquet}')")


def _empresas(df: pd.DataFrame) -> pd.DataFrame:
    cols = ["cnpj", "municipio", "cep", "logradouro", "numero", "bairro"]
    e = df[[c for c in cols if c in df.columns]].copy()
    for c in cols:
        if c not in e.columns:
            e[c] = None
    e["pn"] = df["pn"].astype(bool).to_numpy() if "pn" in df.columns else False
    if "natureza" in df.columns:
        e["pn"] = e["pn"] | (df["natureza"].astype(str).str.strip() == "2135").to_numpy()
    # 2135: descarta logradouro, número e CEP antes de qualquer casamento.
    for c in ("logradouro", "numero", "cep"):
        e.loc[e["pn"], c] = None
    return e[cols + ["pn"]]


def geocodificar(con: duckdb.DuckDBPyConnection, empresas: pd.DataFrame, fuzzy: bool = True) -> pd.DataFrame:
    """Casa cada empresa com o CNEFE. Devolve cnpj, lat, lon, nivel, metodo, score, setor."""
    con.register("emp_in", _empresas(empresas))
    con.execute("""
        CREATE OR REPLACE TEMP TABLE l AS
        SELECT cnpj, try_cast(municipio AS INTEGER) AS mun, try_cast(regexp_replace(coalesce(cep, ''), '[^0-9]', '', 'g') AS INTEGER) AS cep,
          chave_rua(logradouro) AS rua, sem_titulo(chave_rua(logradouro)) AS rua2, num(numero) AS numero,
          chave_bairro(bairro) AS bairro, pn
        FROM emp_in;
        CREATE OR REPLACE TEMP TABLE ce AS SELECT *, sem_titulo(rua) AS rua2 FROM cnefe;
        -- pontos por endereço (rua + número), com e sem CEP
        CREATE OR REPLACE TEMP TABLE a AS SELECT mun, cep, rua, numero, arg_max(setor, n) setor, arg_max(lat, n) lat, arg_max(lon, n) lon
          FROM ce WHERE rua IS NOT NULL AND numero IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE a2 AS SELECT mun, cep, rua2, numero, arg_max(setor, n) setor, avg(lat) lat, avg(lon) lon
          FROM ce WHERE rua2 IS NOT NULL AND numero IS NOT NULL GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE a3 AS SELECT mun, rua2, numero, arg_max(setor, n) setor, avg(lat) lat, avg(lon) lon
          FROM ce WHERE rua2 IS NOT NULL AND numero IS NOT NULL GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE ab AS SELECT mun, bairro, rua2, numero, arg_max(setor, n) setor, avg(lat) lat, avg(lon) lon
          FROM ce WHERE rua2 IS NOT NULL AND numero IS NOT NULL AND bairro IS NOT NULL GROUP BY ALL
          HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE r AS SELECT g.*, q.abertura FROM (SELECT mun, cep, rua2, arg_max(setor, n) setor, median(lat) lat, median(lon) lon FROM ce WHERE rua2 IS NOT NULL GROUP BY ALL) g JOIN (SELECT mun, cep, rua2, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) abertura FROM ce WHERE rua2 IS NOT NULL GROUP BY ALL) q ON g.mun IS NOT DISTINCT FROM q.mun AND g.cep IS NOT DISTINCT FROM q.cep AND g.rua2 IS NOT DISTINCT FROM q.rua2;
        CREATE OR REPLACE TEMP TABLE r3 AS SELECT g.*, q.abertura FROM (SELECT mun, rua2, arg_max(setor, n) setor, median(lat) lat, median(lon) lon FROM ce WHERE rua2 IS NOT NULL GROUP BY ALL) g JOIN (SELECT mun, rua2, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) abertura FROM ce WHERE rua2 IS NOT NULL GROUP BY ALL) q ON g.mun IS NOT DISTINCT FROM q.mun AND g.rua2 IS NOT DISTINCT FROM q.rua2;
        CREATE OR REPLACE TEMP TABLE rb AS SELECT g.*, q.abertura FROM (SELECT mun, bairro, rua2, arg_max(setor, n) setor, median(lat) lat, median(lon) lon FROM ce WHERE rua2 IS NOT NULL AND bairro IS NOT NULL GROUP BY ALL) g JOIN (SELECT mun, bairro, rua2, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) abertura FROM ce WHERE rua2 IS NOT NULL AND bairro IS NOT NULL GROUP BY ALL) q ON g.mun IS NOT DISTINCT FROM q.mun AND g.bairro IS NOT DISTINCT FROM q.bairro AND g.rua2 IS NOT DISTINCT FROM q.rua2;
        CREATE OR REPLACE TEMP TABLE z AS SELECT g.*, q.abertura FROM (SELECT mun, cep, arg_max(setor, n) setor, median(lat) lat, median(lon) lon FROM ce WHERE cep IS NOT NULL GROUP BY ALL) g JOIN (SELECT mun, cep, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) abertura FROM ce WHERE cep IS NOT NULL GROUP BY ALL) q ON g.mun IS NOT DISTINCT FROM q.mun AND g.cep IS NOT DISTINCT FROM q.cep;
        CREATE OR REPLACE TEMP TABLE b AS SELECT mun, bairro, mode(setor) setor, median(lat) lat, median(lon) lon
          FROM ce WHERE bairro IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE res (cnpj VARCHAR, setor VARCHAR, lat DOUBLE, lon DOUBLE, nivel INTEGER, metodo VARCHAR, score DOUBLE);
    """)

    def falta() -> str:
        return "SELECT * FROM l WHERE cnpj NOT IN (SELECT cnpj FROM res)"

    # 2135 só entra nas etapas de bairro.
    pj = "NOT pn"
    con.execute(f"""
        INSERT INTO res SELECT l.cnpj, a.setor, a.lat, a.lon, 1, 'exato', 1.0 FROM l JOIN a USING (mun, cep, rua, numero) WHERE {pj};
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, a2.setor, a2.lat, a2.lon, 1, 'exato', 0.97
          FROM ({falta()}) f JOIN a2 ON f.mun = a2.mun AND f.cep = a2.cep AND f.rua2 = a2.rua2 AND f.numero = a2.numero WHERE {pj};
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, a3.setor, a3.lat, a3.lon, 1, 'exato_mun', 0.9
          FROM ({falta()}) f JOIN a3 ON f.mun = a3.mun AND f.rua2 = a3.rua2 AND f.numero = a3.numero
          WHERE {pj};
    """)

    def vizinho(tab: str, chaves: list[str], metodo: str, score: float, extra_join: str = "", extra_where: str = "") -> None:
        on = " AND ".join(f"f.{k} = x.{k}" for k in chaves)
        con.execute(f"""
            CREATE OR REPLACE TEMP TABLE v AS
              SELECT f.cnpj, abs(x.numero - f.numero) AS d, x.setor, x.lat, x.lon FROM (SELECT * FROM ({falta()}) WHERE numero IS NOT NULL AND {pj}) f
                ASOF JOIN {tab} x ON {on} AND f.numero >= x.numero
              UNION ALL
              SELECT f.cnpj, abs(x.numero - f.numero), x.setor, x.lat, x.lon FROM (SELECT * FROM ({falta()}) WHERE numero IS NOT NULL AND {pj}) f
                ASOF JOIN {tab} x ON {on} AND f.numero <= x.numero;
            INSERT INTO res SELECT v.cnpj, arg_min(v.setor, d), arg_min(v.lat, d), arg_min(v.lon, d), 2, '{metodo}',
                {score} - 0.2 * min(d) / {DIST_VIZINHO_MAX}
              FROM v JOIN ({falta()}) f USING (cnpj) {extra_join} WHERE d <= {DIST_VIZINHO_MAX} {extra_where} GROUP BY v.cnpj;
        """)

    vizinho("a2", ["mun", "cep", "rua2"], "vizinho_cep", 0.85)
    vizinho("a3", ["mun", "rua2"], "vizinho_rua", 0.75,
            "JOIN r3 ON r3.mun = f.mun AND r3.rua2 = f.rua2", f"AND r3.abertura < {ABERTURA_RUA_MUN}")
    # mesma rua, mesmo bairro, outro CEP: o bairro limita ruas homônimas distantes.
    vizinho("ab", ["mun", "bairro", "rua2"], "vizinho_rua", 0.72,
            "JOIN rb ON rb.mun = f.mun AND rb.bairro = f.bairro AND rb.rua2 = f.rua2", f"AND rb.abertura < {ABERTURA_BAIRRO_RUA}")

    if fuzzy:
        # logradouro parecido dentro do mesmo CEP (erro de grafia), só quando o melhor candidato é único.
        con.execute(f"""
            CREATE OR REPLACE TEMP TABLE fz AS
              SELECT f.cnpj, f.numero, x.rua2, x.numero AS xn, x.setor, x.lat, x.lon,
                     jaro_winkler_similarity(f.rua2, x.rua2) AS s
              FROM (SELECT * FROM ({falta()}) WHERE {pj} AND rua2 IS NOT NULL AND length(rua2) >= 5) f
              JOIN (SELECT DISTINCT mun, cep, rua2 FROM r WHERE rua2 IS NOT NULL) xr ON xr.mun = f.mun AND xr.cep = f.cep
              JOIN a2 x ON x.mun = xr.mun AND x.cep = xr.cep AND x.rua2 = xr.rua2
              WHERE jaro_winkler_similarity(f.rua2, x.rua2) >= {FUZZY_MIN} AND x.rua2 <> f.rua2;
            CREATE OR REPLACE TEMP TABLE fzb AS
              SELECT cnpj, rua2 FROM (SELECT cnpj, rua2, max(s) s FROM fz GROUP BY ALL)
              QUALIFY count(*) OVER (PARTITION BY cnpj) = 1;
            CREATE OR REPLACE TEMP TABLE fzc AS SELECT fz.* FROM fz JOIN fzb USING (cnpj, rua2);
            INSERT INTO res SELECT cnpj, arg_max(setor, s), arg_max(lat, s), arg_max(lon, s), 1, 'aprox_cep', 0.85
              FROM fzc WHERE numero IS NOT NULL AND xn = numero GROUP BY cnpj;
            INSERT INTO res SELECT cnpj, arg_min(setor, abs(xn - numero)), arg_min(lat, abs(xn - numero)), arg_min(lon, abs(xn - numero)), 2, 'aprox_cep', 0.65
              FROM fzc WHERE numero IS NOT NULL AND cnpj NOT IN (SELECT cnpj FROM res) AND abs(xn - numero) <= {DIST_VIZINHO_MAX} GROUP BY cnpj;
            INSERT INTO res SELECT cnpj, mode(setor), median(lat), median(lon), 2, 'aprox_cep', 0.6
              FROM fzc WHERE cnpj NOT IN (SELECT cnpj FROM res) GROUP BY cnpj
              HAVING max(lat) - min(lat) + max(lon) - min(lon) < {ABERTURA_RUA_CEP};
        """)

    con.execute(f"""
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, r.setor, r.lat, r.lon, 2, 'rua_cep', 0.6
          FROM ({falta()}) f JOIN r ON f.mun = r.mun AND f.cep = r.cep AND f.rua2 = r.rua2 WHERE {pj} AND r.abertura < {ABERTURA_RUA_CEP};
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, r3.setor, r3.lat, r3.lon, 2, 'rua_mun', 0.55
          FROM ({falta()}) f JOIN r3 ON f.mun = r3.mun AND f.rua2 = r3.rua2 WHERE {pj} AND r3.abertura < {ABERTURA_CEP};
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, z.setor, z.lat, z.lon, 3, 'cep', 0.4
          FROM ({falta()}) f JOIN z ON f.mun = z.mun AND f.cep = z.cep WHERE {pj} AND z.abertura < {ABERTURA_CEP};
        INSERT INTO res SELECT DISTINCT ON (f.cnpj) f.cnpj, b.setor, b.lat, b.lon, 4, 'bairro', 0.25
          FROM ({falta()}) f JOIN b ON f.mun = b.mun AND f.bairro = b.bairro;
        INSERT INTO res SELECT f.cnpj, NULL, NULL, NULL, 5, 'municipio', 0.0 FROM ({falta()}) f;
        -- 2135: nunca melhor que bairro.
        UPDATE res SET nivel = 4, metodo = 'bairro' WHERE nivel < 4 AND cnpj IN (SELECT cnpj FROM l WHERE pn);
    """)
    out = con.execute("""
        SELECT res.cnpj, CASE WHEN res.nivel <= 4 THEN round(res.lat, 6) END AS lat,
               CASE WHEN res.nivel <= 4 THEN round(res.lon, 6) END AS lon,
               CASE WHEN res.nivel <= 3 THEN res.setor END AS setor,
               res.nivel, res.metodo, round(res.score, 3) AS score, l.pn
        FROM res JOIN l USING (cnpj) ORDER BY res.cnpj
    """).df()
    con.unregister("emp_in")
    return out


def combinar(atual: pd.DataFrame, novo: pd.DataFrame) -> pd.DataFrame:
    """Mantém, por empresa, o melhor nível entre o atual e o CNEFE (menor nível > 0). Empate fica com o atual."""
    m = atual.merge(novo[["cnpj", "lat", "lon", "nivel", "metodo", "score"]], on="cnpj", how="left", suffixes=("", "_cnefe"))
    usa = m["nivel_cnefe"].notna() & ((m["nivel"] <= 0) | (m["nivel_cnefe"] < m["nivel"]))
    m["nivel_final"] = m["nivel"].where(~usa, m["nivel_cnefe"]).astype(int)
    m["fonte_final"] = pd.Series("atual", index=m.index).where(~usa, "cnefe")
    return m
