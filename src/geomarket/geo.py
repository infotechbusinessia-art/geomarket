"""Endereço da Receita -> coordenada e setor censitário, com o CNEFE do Censo 2022 (IBGE). Sem API paga.

Níveis de precisão gravados em `nivel`:
  1  rua e número encontrados
  2  mesma rua, número vizinho (diferença de até 200), grafia aproximada da rua, ou centro da rua
  3  centro de um CEP pequeno
  4  centro do bairro
  5  só o município (não vira ponto no mapa)
"""

from __future__ import annotations

import csv
import hashlib
import inspect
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


FUZZY_NUMERAIS = (
    "ZERO UM UMA UNS UMAS DOIS DUAS TRES QUATRO CINCO SEIS SETE OITO NOVE DEZ ONZE DOZE TREZE QUATORZE CATORZE QUINZE DEZESSEIS "
    "DEZESSETE DEZOITO DEZENOVE VINTE TRINTA QUARENTA CINQUENTA SESSENTA SETENTA OITENTA NOVENTA CEM CENTO DUZENTOS DUZENTAS "
    "TREZENTOS TREZENTAS QUATROCENTOS QUATROCENTAS QUINHENTOS QUINHENTAS SEISCENTOS SEISCENTAS SETECENTOS SETECENTAS OITOCENTOS "
    "OITOCENTAS NOVECENTOS NOVECENTAS MIL MILHAO MILHOES PRIMEIRO PRIMEIRA PRIMEIROS PRIMEIRAS SEGUNDO SEGUNDA SEGUNDOS SEGUNDAS "
    "TERCEIRO TERCEIRA TERCEIROS TERCEIRAS QUARTO QUARTA QUINTA QUINTO SEXTO SEXTA SETIMO SETIMA OITAVO OITAVA NONO NONA DECIMO "
    "DECIMA UNDECIMO UNDECIMA DUODECIMO DUODECIMA VIGESIMO VIGESIMA TRIGESIMO TRIGESIMA CENTESIMO CENTESIMA II III IV VI VII VIII "
    "IX XI XII XIII XIV XV XVI XVII XVIII XIX XX XXI XXII XXIII XXIV XXV XXX XL "
).split()
FUZZY_VERSION = "cnefe-fuzzy-3"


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
CREATE OR REPLACE MACRO tem_numero(t) AS (regexp_matches(strip_accents(upper(coalesce(t, ''))), '[0-9]') OR len(list_filter(_tok(t), lambda x: list_contains({_lista(FUZZY_NUMERAIS)}, x))) > 0 OR coalesce(list_extract(_tok(t), -1) IN ('I','V','X'), false));
CREATE OR REPLACE MACRO palavras_compativeis(a, b) AS (
  replace(a, ' ', '') = replace(b, ' ', '') OR (
    len(string_split(a, ' ')) = len(string_split(b, ' '))
    AND len(list_filter(range(1, len(string_split(a, ' ')) + 1), lambda i:
      jaro_winkler_similarity(string_split(a, ' ')[i], string_split(b, ' ')[i]) < 0.80
      OR (
        length(string_split(a, ' ')[i]) >= 4
        AND left(string_split(a, ' ')[i], length(string_split(a, ' ')[i]) - 1) = left(string_split(b, ' ')[i], length(string_split(b, ' ')[i]) - 1)
        AND ((right(string_split(a, ' ')[i], 1) = 'O' AND right(string_split(b, ' ')[i], 1) = 'A')
          OR (right(string_split(a, ' ')[i], 1) = 'A' AND right(string_split(b, ' ')[i], 1) = 'O'))
      ))) = 0));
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


def _dispersao(nome: str, chaves: str, onde: str) -> str:
    """Centro (mediana) e abertura (p90 - p10 de lat + lon) por grupo.

    A abertura sai numa agregação separada: no DuckDB 2.0, median junto com quantile_cont no mesmo
    GROUP BY estoura disco e memória em UFs grandes (SP passou de 60 GB de spill).
    """
    junta = " AND ".join(f"g.{k.strip()} IS NOT DISTINCT FROM q.{k.strip()}" for k in chaves.split(","))
    return (
        f"CREATE OR REPLACE TEMP TABLE {nome} AS SELECT g.*, q.abertura FROM "
        f"(SELECT {chaves}, arg_max(setor, n) AS setor, median(lat) AS lat, median(lon) AS lon FROM e WHERE {onde} GROUP BY ALL) g "
        f"JOIN (SELECT {chaves}, quantile_cont(lat, 0.9) - quantile_cont(lat, 0.1) + quantile_cont(lon, 0.9) - quantile_cont(lon, 0.1) AS abertura "
        f"FROM e WHERE {onde} GROUP BY ALL) q ON {junta};"
    )


DIST_VIZINHO_MAX = 200
FUZZY_MIN = 0.95
FUZZY_MARGEM = 0.02
FUZZY_NUMERO_MAX = 100
FUZZY_BAIRRO_MIN = 0.85


def localizar(con: duckdb.DuckDBPyConnection, uf: str, classificados: str, cnefe_: Path, municipios: Path, destino: Path) -> int:
    """cnpj -> setor, lat, lon e nível de precisão, para todos os ativos da UF (inclusive MEI, só para contagens).

    Cascata, do mais preciso para o menos:
      1  rua e número (CEP igual; ou município, quando o endereço é compacto)
      2  número vizinho (até 200) na mesma rua: mesmo CEP; município com rua compacta; mesmo bairro com rua compacta
      2  centro da rua no CEP, ou no município quando a rua é compacta
      2  grafia aproximada da rua (Jaro-Winkler >= 0,95, melhor candidato único) dentro do CEP, nunca nível 1;
         não vale para nome de rua com número; casamento duvidoso segue para os níveis 3 a 5
      3  centro de um CEP pequeno
      4  centro do bairro
      5  só o município
    Natureza 2135 fora do MEI e demais pessoas naturais (tipo 'pn') nunca ficam melhor que bairro (nível >= 4).
    MEI continua como antes e segue fora da base vendável.
    """
    cols = {r[0] for r in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{classificados}')").fetchall()}
    pn = "c.tipo = 'pn'" if "tipo" in cols else "false"
    if "tipo" not in cols and "natureza" in cols:
        # MEI também tem natureza 2135, mas é 'mei' e fica fora da base vendável: não muda.
        pn = "c.natureza = '2135'"
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE e AS SELECT *, sem_titulo(rua) AS rua2 FROM read_parquet('{cnefe_}');
        CREATE OR REPLACE TEMP TABLE l AS
          SELECT c.cnpj, m.ibge::INTEGER AS mun, try_cast(c.cep AS INTEGER) AS cep, chave_rua(c.logradouro) AS rua,
            sem_titulo(chave_rua(c.logradouro)) AS rua2, num(c.numero) AS numero, chave_bairro(c.bairro) AS bairro,
            {pn} AS pn, tem_numero(c.logradouro) AS rua_numerada
          FROM read_parquet('{classificados}') c JOIN read_json('{municipios}') m ON m.tom = c.tom WHERE c.uf = '{uf}';
        -- Rua e número. Com CEP igual vale direto; sem CEP, só quando o par é único no município.
        CREATE OR REPLACE TEMP TABLE a AS SELECT mun, cep, rua, numero, arg_max(setor, n) AS setor, arg_max(lat, n) AS lat, arg_max(lon, n) AS lon,
            sum(n) AS n FROM e WHERE rua IS NOT NULL AND numero IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE a2 AS SELECT mun, cep, rua2, numero, arg_max(setor, n) AS setor, avg(lat) AS lat,
            avg(lon) AS lon FROM e WHERE rua2 IS NOT NULL AND numero IS NOT NULL GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE a3 AS SELECT mun, rua2, numero, arg_max(setor, n) AS setor, avg(lat) AS lat,
            avg(lon) AS lon FROM e WHERE rua2 IS NOT NULL AND numero IS NOT NULL GROUP BY ALL HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        CREATE OR REPLACE TEMP TABLE ab AS SELECT mun, bairro, rua2, numero, arg_max(setor, n) AS setor, avg(lat) AS lat,
            avg(lon) AS lon FROM e WHERE rua2 IS NOT NULL AND numero IS NOT NULL AND bairro IS NOT NULL GROUP BY ALL
            HAVING max(lat) - min(lat) + max(lon) - min(lon) < 0.004;
        {_dispersao("r", "mun, cep, rua2", "rua2 IS NOT NULL")}
        {_dispersao("r3", "mun, rua2", "rua2 IS NOT NULL")}
        {_dispersao("rb", "mun, bairro, rua2", "rua2 IS NOT NULL AND bairro IS NOT NULL")}
        {_dispersao("z", "mun, cep", "cep IS NOT NULL")}
        CREATE OR REPLACE TEMP TABLE b AS SELECT mun, bairro, arg_max(setor, n) AS setor, median(lat) AS lat, median(lon) AS lon
            FROM e WHERE bairro IS NOT NULL GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE p1 AS SELECT cnpj, setor, lat, lon, 1 AS nivel FROM l JOIN a USING (mun, cep, rua, numero);
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT DISTINCT ON (f.cnpj) f.cnpj, a2.setor, a2.lat, a2.lon, 1 FROM f JOIN a2
          ON f.mun = a2.mun AND f.cep = a2.cep AND f.rua2 = a2.rua2 AND f.numero = a2.numero;
        CREATE OR REPLACE TEMP TABLE f AS SELECT * FROM l ANTI JOIN p1 USING (cnpj);
        INSERT INTO p1 SELECT DISTINCT ON (f.cnpj) f.cnpj, a3.setor, a3.lat, a3.lon, 1 FROM f JOIN a3
          ON f.mun = a3.mun AND f.rua2 = a3.rua2 AND f.numero = a3.numero;
    """)  # fmt: skip

    def falta() -> str:
        return "SELECT * FROM l ANTI JOIN p1 USING (cnpj)"

    def vizinho(tab: str, chaves: list[str], extra_join: str = "", extra_where: str = "") -> None:
        on = " AND ".join(f"f.{k} = x.{k}" for k in chaves)
        con.execute(f"""
            CREATE OR REPLACE TEMP TABLE f AS {falta()};
            CREATE OR REPLACE TEMP TABLE v AS
              SELECT f.cnpj, abs(x.numero - f.numero) AS d, x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
                ASOF JOIN {tab} x ON {on} AND f.numero >= x.numero
              UNION ALL
              SELECT f.cnpj, abs(x.numero - f.numero), x.setor, x.lat, x.lon FROM (SELECT * FROM f WHERE numero IS NOT NULL) f
                ASOF JOIN {tab} x ON {on} AND f.numero <= x.numero;
            INSERT INTO p1 SELECT v.cnpj, arg_min(v.setor, d), arg_min(v.lat, d), arg_min(v.lon, d), 2 FROM v
              JOIN f USING (cnpj) {extra_join} WHERE d <= {DIST_VIZINHO_MAX} {extra_where} GROUP BY v.cnpj;
        """)

    # Número vizinho na mesma rua: mesmo CEP; município com rua compacta; mesmo bairro com rua compacta.
    vizinho("a2", ["mun", "cep", "rua2"])
    vizinho("a3", ["mun", "rua2"], "JOIN r3 ON r3.mun = f.mun AND r3.rua2 = f.rua2", "AND r3.abertura < 0.05")
    vizinho("ab", ["mun", "bairro", "rua2"], "JOIN rb ON rb.mun = f.mun AND rb.bairro = f.bairro AND rb.rua2 = f.rua2", "AND rb.abertura < 0.02")

    # Centro da rua (nível 2, como a rua no Nominatim).
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE f AS {falta()};
        INSERT INTO p1 SELECT DISTINCT ON (f.cnpj) f.cnpj, r.setor, r.lat, r.lon, 2 FROM f JOIN r
          ON f.mun = r.mun AND f.cep = r.cep AND f.rua2 = r.rua2 WHERE r.abertura < 0.02;
        CREATE OR REPLACE TEMP TABLE f AS {falta()};
        INSERT INTO p1 SELECT DISTINCT ON (f.cnpj) f.cnpj, r3.setor, r3.lat, r3.lon, 2 FROM f JOIN r3
          ON f.mun = r3.mun AND f.rua2 = r3.rua2 WHERE r3.abertura < 0.01;
    """)

    # Grafia aproximada da rua dentro do CEP, só quando o melhor candidato é uma única rua.
    # Vem depois do centro da rua de mesmo nome: a rua exata sempre tem prioridade.
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE f AS {falta()};
        -- Compara cada par de ruas uma vez, não uma vez por endereço.
        CREATE OR REPLACE TEMP TABLE fzruas AS SELECT DISTINCT mun, cep, rua2 FROM r WHERE rua2 IS NOT NULL AND cep IS NOT NULL;
        CREATE OR REPLACE TEMP TABLE fzpares AS
          SELECT f.mun, f.cep, f.rua2 AS origem, xr.rua2, jaro_winkler_similarity(f.rua2, xr.rua2) AS s
          FROM (SELECT DISTINCT mun, cep, rua2 FROM f WHERE rua2 IS NOT NULL AND length(rua2) >= 5 AND cep IS NOT NULL) f
          JOIN fzruas xr ON xr.mun = f.mun AND xr.cep = f.cep
          WHERE xr.rua2 <> f.rua2 AND jaro_winkler_similarity(f.rua2, xr.rua2) >= {FUZZY_MIN - FUZZY_MARGEM};
        CREATE OR REPLACE TEMP TABLE fz AS
          SELECT f.cnpj, f.numero, x.rua2, x.numero AS xn, x.setor, x.lat, x.lon, pr.s
          FROM f
          JOIN fzpares pr ON pr.mun = f.mun AND pr.cep = f.cep AND pr.origem = f.rua2
          JOIN a2 x ON x.mun = pr.mun AND x.cep = pr.cep AND x.rua2 = pr.rua2
          WHERE pr.s >= {FUZZY_MIN}
            AND NOT f.rua_numerada AND NOT tem_numero(f.rua2) AND NOT tem_numero(x.rua2);
        -- Só a rua mais parecida; se duas ruas empatam na melhor semelhança, não casa.
        CREATE OR REPLACE TEMP TABLE fzb AS
          SELECT cnpj, rua2 FROM (SELECT cnpj, rua2, max(s) AS s FROM fz GROUP BY ALL)
          QUALIFY s = max(s) OVER (PARTITION BY cnpj) AND count(*) OVER (PARTITION BY cnpj, s) = 1;
        -- Casamento duvidoso não sobe de nível: segue para CEP, bairro ou município.
        -- Confiável = vantagem sobre qualquer outra rua do CEP, número igual ou próximo (<= 100),
        -- bairro compatível e nenhuma rua com o mesmo nome no CEP.
        CREATE OR REPLACE TEMP TABLE fzescolha AS
          SELECT l.cnpj, l.mun, l.cep, l.rua2 AS origem, l.bairro, b.rua2, max(fz.s) AS s, min(abs(fz.xn - fz.numero)) AS dif
          FROM fzb b JOIN fz USING (cnpj, rua2) JOIN l ON l.cnpj = b.cnpj
          GROUP BY ALL;
        CREATE OR REPLACE TEMP TABLE fzbairros AS
          SELECT DISTINCT mun, cep, rua2, bairro FROM e WHERE rua2 IS NOT NULL AND cep IS NOT NULL AND bairro IS NOT NULL;
        CREATE OR REPLACE TEMP TABLE fzdub AS
          SELECT DISTINCT z.cnpj FROM fzescolha z JOIN fzruas q
            ON q.mun = z.mun AND q.cep = z.cep AND q.rua2 = z.origem
          UNION
          SELECT DISTINCT z.cnpj FROM fzescolha z JOIN fzpares q
            ON q.mun = z.mun AND q.cep = z.cep AND q.origem = z.origem
            WHERE q.rua2 <> z.rua2 AND z.s - q.s < {FUZZY_MARGEM}
          UNION
          SELECT cnpj FROM fzescolha WHERE dif IS NULL OR dif > {FUZZY_NUMERO_MAX}
          UNION
          SELECT z.cnpj FROM (SELECT * FROM fzescolha WHERE bairro IS NOT NULL) z
            ANTI JOIN (
              SELECT DISTINCT z.cnpj FROM fzescolha z JOIN fzbairros q
                ON q.mun = z.mun AND q.cep = z.cep AND q.rua2 = z.rua2
              WHERE z.bairro IS NOT NULL AND jaro_winkler_similarity(z.bairro, q.bairro) >= {FUZZY_BAIRRO_MIN}
            ) ok USING (cnpj);
        CREATE OR REPLACE TEMP TABLE fzc AS
          SELECT fz.* FROM fz JOIN fzb USING (cnpj, rua2) ANTI JOIN fzdub ON fzdub.cnpj = fz.cnpj;
        -- Palavra a mais ou a menos, ou troca de masculino/feminino, também é duvidosa.
        -- O ponto escolhido precisa estar num bairro compatível, não só algum outro ponto da rua.
        INSERT INTO fzdub
          SELECT DISTINCT z.cnpj FROM fzescolha z
          WHERE NOT coalesce(palavras_compativeis(z.origem, z.rua2), false);
        CREATE OR REPLACE TEMP TABLE fzpontos AS
          SELECT DISTINCT mun, cep, rua2, numero, bairro FROM e
          WHERE rua2 IS NOT NULL AND cep IS NOT NULL AND numero IS NOT NULL AND bairro IS NOT NULL;
        CREATE OR REPLACE TEMP TABLE fzc AS
          SELECT DISTINCT fz.* FROM fzc fz
          JOIN l ON l.cnpj = fz.cnpj
          LEFT JOIN fzpontos q ON q.mun = l.mun AND q.cep = l.cep AND q.rua2 = fz.rua2 AND q.numero = fz.xn
          WHERE (fz.numero IS NOT NULL AND abs(fz.xn - fz.numero) <= {FUZZY_NUMERO_MAX})
            AND (l.bairro IS NULL OR jaro_winkler_similarity(l.bairro, q.bairro) >= {FUZZY_BAIRRO_MIN})
            AND fz.cnpj NOT IN (SELECT cnpj FROM fzdub);

        -- Grafia aproximada nunca vira nível 1, mesmo com o número igual: fica na rua (nível 2).
        INSERT INTO p1 SELECT cnpj, arg_max(setor, s), arg_max(lat, s), arg_max(lon, s), 2 FROM fzc WHERE numero IS NOT NULL AND xn = numero GROUP BY cnpj;
        INSERT INTO p1 SELECT cnpj, arg_min(setor, abs(xn - numero)), arg_min(lat, abs(xn - numero)), arg_min(lon, abs(xn - numero)), 2
          FROM fzc WHERE numero IS NOT NULL AND cnpj NOT IN (SELECT cnpj FROM p1) AND abs(xn - numero) <= {FUZZY_NUMERO_MAX} GROUP BY cnpj;
    """)

    # Centro de CEP pequeno (3), centro do bairro (4) e município (5).
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE f AS {falta()};
        INSERT INTO p1 SELECT f.cnpj, z.setor, z.lat, z.lon, 3 FROM f JOIN z USING (mun, cep) WHERE z.abertura < 0.01;
        CREATE OR REPLACE TEMP TABLE f AS {falta()};
        INSERT INTO p1 SELECT DISTINCT ON (f.cnpj) f.cnpj, b.setor, b.lat, b.lon, 4 FROM f JOIN b ON f.mun = b.mun AND f.bairro = b.bairro;
    """)
    n = receita._gravar(con, """
        WITH p AS (SELECT DISTINCT ON (cnpj) * FROM p1 ORDER BY cnpj, nivel),
        q AS (SELECT l.cnpj, l.mun, l.pn, CASE WHEN l.pn THEN greatest(coalesce(p.nivel, 5), 4) ELSE coalesce(p.nivel, 5) END AS nivel,
                     coalesce(p.nivel, 5) AS nivel_casado, p.setor, p.lat, p.lon FROM l LEFT JOIN p USING (cnpj))
        SELECT cnpj, mun,
          CASE WHEN nivel_casado <= 3 THEN setor END AS setor,
          CASE WHEN nivel <= 4 THEN round(lat, 6) END AS lat,
          CASE WHEN nivel <= 4 THEN round(lon, 6) END AS lon,
          nivel::TINYINT AS nivel
        FROM q""", destino)
    con.execute("; ".join(f"DROP TABLE IF EXISTS {t}" for t in (
        "e", "l", "a", "a2", "a3", "ab", "r", "r3", "rb", "z", "b", "p1", "f", "v", "fz", "fzb", "fzc",
        "fzruas", "fzpares", "fzescolha", "fzbairros", "fzdub", "fzpontos")))
    conferir_pessoa_natural(con, classificados, destino)
    return n


def assinatura_fuzzy() -> str:
    """Identifica as regras validadas; mudou a geocodificação, a validação anterior deixa de valer."""
    texto = inspect.getsource(localizar) + macros() + repr(
        (FUZZY_VERSION, DIST_VIZINHO_MAX, FUZZY_MIN, FUZZY_MARGEM, FUZZY_NUMERO_MAX, FUZZY_BAIRRO_MIN)
    )
    return hashlib.sha256(texto.encode("utf-8")).hexdigest()


def conferir_pessoa_natural(con: duckdb.DuckDBPyConnection, classificados: str, destino: Path) -> None:
    """Trava de privacidade: natureza 2135 fora do MEI (e demais pessoas naturais) nunca sai com nível 1 a 3.

    Se algum registro sair assim, o arquivo é apagado e a carga falha, sem deixar resultado parcial.
    """
    cols = {r[0] for r in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{classificados}')").fetchall()}
    if "tipo" in cols:
        pn = "c.tipo = 'pn'"
    elif "natureza" in cols:
        pn = "c.natureza = '2135'"
    else:
        Path(destino).unlink(missing_ok=True)
        raise RuntimeError("classificados sem coluna tipo/natureza: não dá para conferir a regra da natureza 2135; resultado apagado.")
    ruins = con.execute(f"""
        SELECT count(*) FROM read_parquet('{destino}') g JOIN read_parquet('{classificados}') c USING (cnpj)
        WHERE {pn} AND g.nivel BETWEEN 1 AND 3""").fetchone()[0]
    if ruins:
        Path(destino).unlink(missing_ok=True)
        raise RuntimeError(f"{ruins} registros de pessoa natural (natureza 2135) com nível 1 a 3; resultado apagado.")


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
