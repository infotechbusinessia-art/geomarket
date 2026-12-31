"""Endereço da Receita -> coordenada e setor censitário, com o CNEFE do Censo 2022 (IBGE). Sem API paga.

Níveis de precisão gravados em `nivel`:
  1  rua e número encontrados
  2  mesma rua, número vizinho (diferença de até 200)
  3  centro da rua no CEP, ou centro de um CEP pequeno
  4  centro do bairro
  5  só o município (não vira ponto no mapa)
"""

from __future__ import annotations

import csv
import io
import json
import re
import time
import unicodedata
import zipfile
from pathlib import Path

import duckdb

from . import fontes, receita

ABREVIADOS = {
    "DR": "DOUTOR", "DRA": "DOUTORA", "PROF": "PROFESSOR", "PROFA": "PROFESSORA", "CEL": "CORONEL", "CAP": "CAPITAO",
    "GAL": "GENERAL", "GEN": "GENERAL", "TEN": "TENENTE", "SGT": "SARGENTO", "MAJ": "MAJOR", "ALM": "ALMIRANTE",
    "BRIG": "BRIGADEIRO", "MAL": "MARECHAL", "PE": "PADRE", "STA": "SANTA", "STO": "SANTO", "PRES": "PRESIDENTE",
    "GOV": "GOVERNADOR", "SEN": "SENADOR", "DEP": "DEPUTADO", "VER": "VEREADOR", "ENG": "ENGENHEIRO",
    "COM": "COMENDADOR", "CONS": "CONSELHEIRO", "DES": "DESEMBARGADOR", "MIN": "MINISTRO", "JD": "JARDIM",
    "VL": "VILA", "PQ": "PARQUE", "PRQ": "PARQUE", "NSA": "NOSSA", "SRA": "SENHORA", "S": "SAO", "D": "DOM",
    "UM": "1", "DOIS": "2", "TRES": "3", "QUATRO": "4", "CINCO": "5", "SEIS": "6", "SETE": "7", "OITO": "8",
    "NOVE": "9", "DEZ": "10", "ONZE": "11", "DOZE": "12", "TREZE": "13", "QUATORZE": "14", "CATORZE": "14",
    "QUINZE": "15", "DEZESSEIS": "16", "DEZESSETE": "17", "DEZOITO": "18", "DEZENOVE": "19", "VINTE": "20", "TRINTA": "30",
}  # fmt: skip
LIGACAO = ["DE", "DA", "DO", "DAS", "DOS", "E", "D"]
TIPOS = [
    "RUA", "R", "AVENIDA", "AV", "TRAVESSA", "TV", "TRAV", "PRACA", "PCA", "ALAMEDA", "AL", "RODOVIA", "ROD", "ESTRADA",
    "EST", "ESTR", "VIA", "VIELA", "LARGO", "LADEIRA", "BECO", "QUADRA", "PASSAGEM", "PSG",
]  # fmt: skip
TITULOS = sorted(
    {v for k, v in ABREVIADOS.items() if not v.isdigit() and v not in ("JARDIM", "VILA", "PARQUE", "NOSSA", "SENHORA", "SAO", "SANTA", "SANTO")}
)


def _lista(xs: list[str]) -> str:
    return "[" + ",".join(f"'{x}'" for x in xs) + "]"


def macros() -> str:
    mapa = "MAP {" + ",".join(f"'{k}':'{v}'" for k, v in ABREVIADOS.items()) + "}"
    return f"""
CREATE OR REPLACE MACRO _tok(t) AS list_filter(string_split(trim(regexp_replace(strip_accents(upper(coalesce(t, ''))), '[^A-Z0-9]+', ' ', 'g')), ' '), lambda x: x <> '');
CREATE OR REPLACE MACRO _semtipo(l) AS CASE WHEN len(l) > 1 AND list_contains({_lista(TIPOS)}, l[1]) THEN l[2:] ELSE l END;
CREATE OR REPLACE MACRO _exp(l) AS list_transform(list_filter(l, lambda x: NOT list_contains({_lista(LIGACAO)}, x)), lambda x: coalesce(({mapa})[x], ltrim(x, '0')));
CREATE OR REPLACE MACRO chave_rua(t) AS nullif(array_to_string(_exp(_semtipo(_tok(t))), ' '), '');
CREATE OR REPLACE MACRO sem_titulo(k) AS nullif(array_to_string(list_filter(string_split(k, ' '), lambda x: NOT list_contains({_lista(TITULOS)}, x)), ' '), '');
CREATE OR REPLACE MACRO chave_bairro(t) AS nullif(array_to_string(_exp(_tok(t)), ' '), '');
CREATE OR REPLACE MACRO num(t) AS CASE WHEN regexp_full_match(trim(coalesce(t, '')), '0*[0-9]{{1,6}}[ ]?[A-Za-z]?') THEN nullif(try_cast(regexp_extract(t, '[0-9]+') AS INTEGER), 0) END;
"""


def slug(nome: str) -> str:
    base = unicodedata.normalize("NFKD", nome).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", base).strip("-")


def referencia_municipios(destino: Path) -> list[dict]:
    """Código da Receita (TOM/SIAFI) -> código, nome e UF do IBGE. Falha se algum município ficar sem par."""
    import requests

    ibge = requests.get("https://servicodados.ibge.gov.br/api/v1/localidades/municipios", timeout=60).json()
    siafi = requests.get(
        "https://raw.githubusercontent.com/kelvins/Municipios-Brasileiros/main/csv/municipios.csv", timeout=60
    ).content.decode("utf-8-sig")
    por_ibge = {m["codigo_ibge"]: m for m in csv.DictReader(io.StringIO(siafi))}
    saida = []
    for m in ibge:
        cod = str(m["id"])
        k = por_ibge.get(cod)
        if not k:
            raise ValueError(f"município {cod} {m['nome']} sem código da Receita")
        uf = fontes.UF_POR_CODIGO[cod[:2]]
        saida.append({"ibge": cod, "tom": int(k["siafi_id"]), "uf": uf, "nome": m["nome"], "slug": slug(m["nome"]),
                      "capital": k["capital"] == "1", "lat": round(float(k["latitude"]), 4), "lon": round(float(k["longitude"]), 4)})  # fmt: skip
    if len({m["tom"] for m in saida}) != len(saida) or len({(m["uf"], m["slug"]) for m in saida}) != len(saida):
        raise ValueError("código da Receita ou slug repetido")
    linhas = ",\n".join(json.dumps(m, ensure_ascii=False, separators=(",", ":")) for m in saida)
    destino.write_text(f"[\n{linhas}\n]\n", encoding="utf-8")
    return saida


def cnefe(con: duckdb.DuckDBPyConnection, zip_: Path, destino: Path, trabalho: Path) -> int:
    """Endereços do CNEFE de uma UF, um por município + rua + número + CEP."""
    if destino.exists():
        return con.execute(f"SELECT count(*) FROM read_parquet('{destino}')").fetchone()[0]
    trabalho.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_) as z:
        csv_ = Path(z.extract(z.namelist()[0], trabalho))
    n = receita._gravar(con, f"""
        SELECT mun, cep, rua, numero, bairro, setor, avg(lat) AS lat, avg(lon) AS lon, count(*)::INTEGER AS n
        FROM (SELECT COD_MUNICIPIO::INTEGER AS mun, CEP::INTEGER AS cep,
            chave_rua(concat_ws(' ', NOM_TITULO_SEGLOGR, NOM_SEGLOGR)) AS rua,
            -- Em Brasília, Goiânia e Palmas o número da porta é o do lote ou da casa.
            coalesce(nullif(try_cast(NUM_ENDERECO AS INTEGER), 0),
              CASE WHEN NOM_COMP_ELEM1 IN ('LOTE', 'CASA') THEN nullif(try_cast(VAL_COMP_ELEM1 AS INTEGER), 0) END) AS numero,
            chave_bairro(DSC_LOCALIDADE) AS bairro, left(COD_SETOR, 15) AS setor,
            try_cast(LATITUDE AS DOUBLE) AS lat, try_cast(LONGITUDE AS DOUBLE) AS lon
          FROM read_csv('{csv_}', delim=';', header=true, all_varchar=true, quote='', escape='', strict_mode=false)
          WHERE try_cast(NV_GEO_COORD AS INTEGER) <= 4 AND try_cast(LATITUDE AS DOUBLE) IS NOT NULL)
        GROUP BY ALL""", destino)  # fmt: skip
    csv_.unlink()
    return n


def localizar(con: duckdb.DuckDBPyConnection, uf: str, classificados: str, cnefe_: Path, municipios: Path, destino: Path) -> int:
    """cnpj -> setor, lat, lon e nível de precisão, para todos os ativos da UF (inclusive MEI, só para contagens)."""
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE e AS SELECT * FROM read_parquet('{cnefe_}');
        CREATE OR REPLACE TEMP TABLE l AS
          SELECT c.cnpj, m.ibge::INTEGER AS mun, try_cast(c.cep AS INTEGER) AS cep, chave_rua(c.logradouro) AS rua,
            sem_titulo(chave_rua(c.logradouro)) AS rua2, num(c.numero) AS numero, chave_bairro(c.bairro) AS bairro
          FROM read_parquet('{classificados}') c JOIN read_json('{municipios}') m ON m.tom = c.tom WHERE c.uf = '{uf}';
        -- Rua e número. Com CEP igual vale direto; sem CEP, só quando o par é único no município.
        CREATE OR REPLACE TEMP TABLE a AS SELECT mun, cep, rua, numero, arg_max(setor, n) AS setor, arg_max(lat, n) AS lat, arg_max(lon, n) AS lon,
            sum(n) AS n FROM e WHERE rua IS NOT NULL AND numero IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE a2 AS SELECT mun, cep, sem_titulo(rua) AS rua, numero, arg_max(setor, n) AS setor, avg(lat) AS lat,
            avg(lon) AS lon FROM a GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE a3 AS SELECT mun, sem_titulo(rua) AS rua, numero, arg_max(setor, n) AS setor, avg(lat) AS lat,
            avg(lon) AS lon FROM a GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE r AS SELECT mun, cep, sem_titulo(rua) AS rua, mode(setor) AS setor, median(lat) AS lat,
            median(lon) AS lon, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) AS abertura
            FROM e WHERE rua IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE r3 AS SELECT mun, sem_titulo(rua) AS rua, mode(setor) AS setor, median(lat) AS lat, median(lon) AS lon,
            quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) AS abertura
            FROM e WHERE rua IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE z AS SELECT mun, cep, mode(setor) AS setor, median(lat) AS lat, median(lon) AS lon,
            quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) AS abertura
            FROM e GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE b AS SELECT mun, bairro, mode(setor) AS setor, median(lat) AS lat, median(lon) AS lon
            FROM e WHERE bairro IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE p1 AS SELECT cnpj, setor, lat, lon, 1 AS nivel FROM l JOIN a USING (mun, cep, rua, numero);
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, setor, lat, lon, 1 FROM f JOIN a2 ON f.mun = a2.mun AND f.cep = a2.cep AND f.rua2 = a2.rua AND f.numero = a2.numero;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, setor, lat, lon, 1 FROM f JOIN a3 ON f.mun = a3.mun AND f.rua2 = a3.rua AND f.numero = a3.numero;
        -- Número vizinho na mesma rua: primeiro no mesmo CEP, depois em qualquer CEP do município.
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        CREATE OR REPLACE TEMP TABLE v AS
          SELECT f.cnpj, abs(x.numero - f.numero) AS d, x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
            ASOF JOIN a2 x ON f.mun = x.mun AND f.cep = x.cep AND f.rua2 = x.rua AND f.numero >= x.numero
          UNION ALL SELECT f.cnpj, abs(x.numero - f.numero), x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
            ASOF JOIN a2 x ON f.mun = x.mun AND f.cep = x.cep AND f.rua2 = x.rua AND f.numero <= x.numero;
        INSERT INTO p1 SELECT cnpj, arg_min(setor, d), arg_min(lat, d), arg_min(lon, d), 2 FROM v WHERE d <= 200 GROUP BY cnpj;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        CREATE OR REPLACE TEMP TABLE v AS
          SELECT f.cnpj, abs(x.numero - f.numero) AS d, x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
            ASOF JOIN a3 x ON f.mun = x.mun AND f.rua2 = x.rua AND f.numero >= x.numero
          UNION ALL SELECT f.cnpj, abs(x.numero - f.numero), x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
            ASOF JOIN a3 x ON f.mun = x.mun AND f.rua2 = x.rua AND f.numero <= x.numero;
        -- Ruas com o mesmo nome em bairros distantes ficam de fora: a abertura da rua no município precisa ser pequena.
        INSERT INTO p1 SELECT v.cnpj, arg_min(v.setor, d), arg_min(v.lat, d), arg_min(v.lon, d), 2 FROM v JOIN f USING (cnpj)
          JOIN r3 ON r3.mun = f.mun AND r3.rua = f.rua2 WHERE d <= 200 AND r3.abertura < 0.05 GROUP BY v.cnpj;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, r.setor, r.lat, r.lon, 3 FROM f JOIN r ON f.mun = r.mun AND f.cep = r.cep AND f.rua2 = r.rua WHERE r.abertura < 0.02;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, z.setor, z.lat, z.lon, 3 FROM f JOIN z USING (mun, cep) WHERE z.abertura < 0.01;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, r3.setor, r3.lat, r3.lon, 3 FROM f JOIN r3 ON f.mun = r3.mun AND f.rua2 = r3.rua WHERE r3.abertura < 0.01;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT cnpj, b.setor, b.lat, b.lon, 4 FROM f JOIN b USING (mun, bairro);
    """)  # fmt: skip
    n = receita._gravar(con, """
        SELECT l.cnpj, l.mun, CASE WHEN p.nivel <= 3 THEN p.setor END AS setor, CASE WHEN p.nivel <= 4 THEN round(p.lat, 6) END AS lat,
          CASE WHEN p.nivel <= 4 THEN round(p.lon, 6) END AS lon, coalesce(p.nivel, 5)::TINYINT AS nivel
        FROM l LEFT JOIN (SELECT DISTINCT ON (cnpj) * FROM p1 ORDER BY cnpj, nivel) p USING (cnpj)""", destino)
    con.execute("; ".join(f"DROP TABLE IF EXISTS {t}" for t in ("e", "l", "a", "a2", "a3", "r", "r3", "z", "b", "p1", "f", "v")))
    return n


def processar(base: Path, ibge: Path, saida: Path, municipios: Path, memoria: str = "10GB", ufs: list[str] | None = None) -> dict:
    con = receita.conectar(memoria)
    con.execute(macros())
    (base / "local").mkdir(parents=True, exist_ok=True)
    resumo = base / "local" / "niveis.json"
    niveis: dict[str, dict] = json.loads(resumo.read_text()) if resumo.exists() else {}
    for uf in ufs or list(fontes.UFS):
        t = time.time()
        e = saida / "cnefe" / f"{uf}.parquet"
        n = cnefe(con, ibge / "cnefe" / f"{fontes.UFS[uf]}_{uf}.zip", e, saida / "tmp")
        destino = base / "local" / f"{uf}.parquet"
        if not destino.exists():
            localizar(con, uf, str(base / "classificados.parquet"), e, municipios, destino)
        r = dict(con.execute(f"SELECT nivel, count(*) FROM read_parquet('{destino}') GROUP BY 1 ORDER BY 1").fetchall())
        niveis[uf] = {"enderecos_ibge": n, **{f"n{k}": r.get(k, 0) for k in range(1, 6)}}
        print(uf, niveis[uf], f"{time.time() - t:.0f}s", flush=True)
    resumo.write_text(json.dumps(niveis, indent=1))
    return niveis
