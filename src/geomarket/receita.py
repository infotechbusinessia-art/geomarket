"""Base da Receita para o Brasil inteiro, em SQL no DuckDB.

ZIPs (~7 GB) -> Parquet só com estabelecimentos ativos -> regras de dados -> `vendaveis.parquet` e contagens.

Regras (conferidas por `portas()` antes de qualquer publicação):
  * MEI nunca entra na base vendável; aparece só em contagens. MEI com exclusão futura ainda é MEI.
  * Pessoa natural (empresário individual e naturezas 4xx) sai sem nome, contato, rua, número e CEP completo.
  * Nenhum dado de sócio é baixado.
  * CPF embutido em nome é removido.
"""

from __future__ import annotations

import json
import shutil
import time
import zipfile
from pathlib import Path

import duckdb

from . import fontes

COLUNAS_ESTAB = [
    "basico", "ordem", "dv", "matriz_filial", "fantasia", "situacao", "dt_situacao", "motivo", "cidade_ext", "pais",
    "inicio", "cnae", "cnae_sec", "tipo_log", "logradouro", "numero", "complemento", "bairro", "cep", "uf", "tom",
    "ddd1", "tel1", "ddd2", "tel2", "ddd_fax", "fax", "email", "sit_esp", "dt_sit_esp",
]  # fmt: skip
COLUNAS_EMPRESA = ["basico", "razao", "natureza", "qualificacao", "capital", "porte", "ente"]
COLUNAS_SIMPLES = ["basico", "simples", "dt_simples", "dt_excl_simples", "mei", "dt_mei", "dt_excl_mei"]

DDDS = (
    "11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 "
    "64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99"
).split()

PROVEDORES = (
    "gmail.com hotmail.com yahoo.com.br outlook.com uol.com.br terra.com.br bol.com.br ig.com.br icloud.com live.com "
    "yahoo.com msn.com globo.com globomail.com hotmail.com.br outlook.com.br r7.com oi.com.br zipmail.com.br "
    "superig.com.br brturbo.com.br click21.com.br veloxmail.com.br itelefonica.com.br onda.com.br me.com gmail.com.br "
    "protonmail.com proton.me ymail.com rocketmail.com aol.com pop.com.br ibest.com.br netsite.com.br"
).split()

# Uma linha ou e-mail repetido em muitas empresas quase sempre é do escritório de contabilidade.
EMPRESAS_POR_CONTATO_CONTADOR = 10

MUNICIPIOS = Path(__file__).resolve().parents[2] / "data" / "ref" / "municipios.json"

SEM_CONTROLE = bytes(32 if i == 0 or 0x80 <= i <= 0x9F else i for i in range(256))

MACROS = r"""
CREATE OR REPLACE MACRO limpo(t) AS nullif(trim(regexp_replace(replace(t, chr(0), ''), '\s+', ' ', 'g')), '');
CREATE OR REPLACE MACRO tira_cpf(t) AS regexp_replace(t, '(^|[^0-9])[0-9]{3}[. ]?[0-9]{3}[. ]?[0-9]{3}[- ]?[0-9]{2}($|[^0-9])', '\1 \2', 'g');
-- Duas passadas: o separador entre dois CPFs seguidos só serve a um deles por vez.
CREATE OR REPLACE MACRO sem_cpf(t) AS nullif(trim(regexp_replace(tira_cpf(tira_cpf(coalesce(t, ''))), '\s+', ' ', 'g'), ' -'), '');
CREATE OR REPLACE MACRO digitos(t) AS regexp_replace(coalesce(t, ''), '[^0-9]', '', 'g');
"""


def _dv(tamanho: int) -> str:
    """Expressão SQL do dígito verificador do CNPJ (numérico ou alfanumérico) sobre os `tamanho` primeiros."""
    pesos = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] if tamanho == 12 else [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    soma = " + ".join(f"(ascii(substr(c, {i + 1}, 1)) - 48) * {p}" for i, p in enumerate(pesos))
    return f"CASE WHEN ({soma}) % 11 < 2 THEN 0 ELSE 11 - ({soma}) % 11 END"


MACRO_CNPJ = f"""
CREATE OR REPLACE MACRO cnpj_ok(c) AS
  regexp_full_match(c, '[0-9A-Z]{{12}}[0-9]{{2}}')
  AND ({_dv(12)}) = ascii(substr(c, 13, 1)) - 48
  AND ({_dv(13)}) = ascii(substr(c, 14, 1)) - 48;
"""


def macro_telefone() -> str:
    ddds = ",".join(f"'{d}'" for d in DDDS)
    # Celular antigo, de 8 dígitos começando em 6-9, ganha o nono dígito.
    return f"""
CREATE OR REPLACE MACRO _fone(d, n) AS CASE
  WHEN d NOT IN ({ddds}) OR length(n) NOT IN (8, 9) OR regexp_full_match(n, '(0*|1*|2*|3*|4*|5*|6*|7*|8*|9*)') THEN NULL
  WHEN length(n) = 9 AND n[1] = '9' AND n[2] IN ('5','6','7','8','9') THEN d || n
  WHEN length(n) = 8 AND n[1] IN ('2','3','4','5') THEN d || n
  WHEN length(n) = 8 AND n[1] IN ('6','7','8','9') THEN d || '9' || n
END;
CREATE OR REPLACE MACRO fone(d, n) AS _fone(right(ltrim(digitos(d), '0'), 2), ltrim(digitos(n), '0'));
CREATE OR REPLACE MACRO email_ok(e) AS CASE
  WHEN regexp_full_match(lower(trim(coalesce(e, ''))), '[a-z0-9._%+\\-]+@[a-z0-9\\-]+(\\.[a-z0-9\\-]+)*\\.[a-z]{{2,}}')
  THEN lower(trim(e)) END;
"""


def conectar(memoria: str = "10GB", temporario: Path | None = None) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    tmp = temporario or (fontes.DADOS / "tmp")
    tmp.mkdir(parents=True, exist_ok=True)
    con.execute(f"SET memory_limit='{memoria}'; SET preserve_insertion_order=false; SET temp_directory='{tmp}'")
    con.execute(MACROS + MACRO_CNPJ + macro_telefone())
    return con


def _csv(caminho: Path, colunas: list[str], paralelo: bool = True) -> str:
    cols = ", ".join(f"'{c}': 'VARCHAR'" for c in colunas)
    return (
        f"read_csv('{caminho}', delim=';', quote='\"', escape='\"', header=false, encoding='latin-1', "
        f"strict_mode=false, max_line_size=4000000, parallel={str(paralelo).lower()}, auto_detect=false, "
        f"columns={{{cols}}})"
    )


def _extrair(zip_: Path, pasta: Path) -> Path:
    pasta.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_) as z:
        nome = z.namelist()[0]
        alvo = pasta / f"{zip_.stem}.csv"
        with z.open(nome) as a, open(alvo, "wb") as b:
            # Alguns arquivos trazem bytes de controle que não existem em latin-1 e param a leitura.
            while bloco := a.read(1 << 22):
                b.write(bloco.translate(SEM_CONTROLE))
    return alvo


def _gravar(con: duckdb.DuckDBPyConnection, sql: str, destino: Path, extra: str = "") -> int:
    """COPY atômico: o arquivo só aparece com o nome final quando está completo."""
    destino.parent.mkdir(parents=True, exist_ok=True)
    tmp = destino.with_name(destino.name + ".tmp")
    con.execute(f"COPY ({sql}) TO '{tmp}' (FORMAT parquet, COMPRESSION zstd{extra})")
    tmp.replace(destino)
    return con.execute(f"SELECT count(*) FROM read_parquet('{destino}')").fetchone()[0]


def _gravar_csv(con: duckdb.DuckDBPyConnection, csv: Path, colunas: list[str], sql: str, destino: Path) -> int:
    """`sql` usa {csv}. Quebra de linha dentro de aspas impede a leitura paralela; nesse caso lê em uma só linha de execução."""
    try:
        return _gravar(con, sql.replace("{csv}", _csv(csv, colunas)), destino)
    except duckdb.Error as e:
        if "arallel" not in str(e):
            raise
        return _gravar(con, sql.replace("{csv}", _csv(csv, colunas, paralelo=False)), destino)


def processar(
    brutos: Path, saida: Path, mes: str, memoria: str = "10GB", manter_zips: bool = True, completa: bool = True
) -> dict:
    """Roda tudo. Cada etapa pronta é reaproveitada, então repetir não refaz trabalho.

    `completa` exige as 10 partes de cada arquivo: carga pela metade daria contagens erradas sem nenhum aviso.
    """
    if completa:
        faltam = [
            n for n in fontes.ARQUIVOS_RECEITA
            if not (brutos / f"{n}.zip").exists()
            and not any(saida.glob(f"*/{n}.parquet"))
            and not (n == "Simples" and (saida / "simples.parquet").exists())
        ]
        if faltam:
            raise SystemExit(f"Carga incompleta em {brutos}: faltam {', '.join(faltam)}")
    saida.mkdir(parents=True, exist_ok=True)
    con = conectar(memoria)
    tempos: dict[str, float] = {}
    trabalho = saida / "tmp"
    ref = mes.replace("-", "") + "28"  # mesma data de referência da amostra validada

    def etapa(nome: str, destino: Path, fazer) -> None:
        if destino.exists():
            return
        t = time.time()
        n = fazer()
        tempos[nome] = round(time.time() - t, 1)
        print(f"{nome}: {n:,} linhas em {tempos[nome]}s", flush=True)

    zips = lambda prefixo: sorted(brutos.glob(f"{prefixo}[0-9].zip")) or sorted(brutos.glob(f"{prefixo}*.zip"))  # noqa: E731

    def simples() -> int:
        csv = _extrair(zips("Simples")[0], trabalho)
        ativo = "upper(trim({0})) = 'S' AND (coalesce(trim({1}), '') IN ('', '00000000') OR trim({1}) > '" + ref + "')"
        n = _gravar_csv(
            con, csv, COLUNAS_SIMPLES,
            f"SELECT basico, ({ativo.format('mei', 'dt_excl_mei')}) AS mei, "
            f"({ativo.format('simples', 'dt_excl_simples')}) AS simples "
            "FROM {csv} WHERE upper(trim(mei)) = 'S' OR upper(trim(simples)) = 'S'",
            saida / "simples.parquet",
        )
        csv.unlink()
        return n

    etapa("simples", saida / "simples.parquet", simples)

    def estab(z: Path) -> int:
        csv = _extrair(z, trabalho)
        n = _gravar_csv(
            con, csv, COLUNAS_ESTAB,
            """SELECT basico || ordem || dv AS cnpj, basico, matriz_filial = '1' AS matriz, limpo(fantasia) AS fantasia,
                  inicio, cnae, cnae_sec, limpo(tipo_log) AS tipo_log, limpo(logradouro) AS logradouro,
                  limpo(numero) AS numero, limpo(bairro) AS bairro, digitos(cep) AS cep, uf, tom::INTEGER AS tom,
                  fone(ddd1, tel1) AS fone1, fone(ddd2, tel2) AS fone2, email_ok(email) AS email
                FROM {csv} WHERE situacao = '02' AND uf <> 'EX' AND cnae IS NOT NULL""",
            saida / "ativos" / f"{z.stem}.parquet",
        )
        csv.unlink()
        if not manter_zips:
            z.unlink()
        return n

    for z in zips("Estabelecimentos"):
        etapa(z.stem, saida / "ativos" / f"{z.stem}.parquet", lambda z=z: estab(z))

    def empresa(z: Path) -> int:
        csv = _extrair(z, trabalho)
        n = _gravar_csv(
            con, csv, COLUNAS_EMPRESA,
            f"""SELECT basico, limpo(razao) AS razao, digitos(natureza) AS natureza, coalesce(porte, '00') AS porte,
                  try_cast(replace(capital, ',', '.') AS DOUBLE) AS capital
                FROM {{csv}}
                WHERE basico IN (SELECT basico FROM read_parquet('{saida}/ativos/*.parquet'))""",
            saida / "empresas" / f"{z.stem}.parquet",
        )
        csv.unlink()
        if not manter_zips:
            z.unlink()
        return n

    for z in zips("Empresas"):
        etapa(z.stem, saida / "empresas" / f"{z.stem}.parquet", lambda z=z: empresa(z))
    shutil.rmtree(trabalho, ignore_errors=True)

    # Só um estabelecimento por CNPJ, com DV válido, e a empresa correspondente precisa existir.
    # Quando a UF não bate com o município, vale a do município (em nov/2026, um caso, em que o CEP confirma o município).
    # A Receita repete algumas empresas no arquivo; sem isto, cada repetição viraria um lead em dobro.
    empresas = f"read_parquet('{saida}/empresas/*.parquet')"
    etapa("classificados", saida / "classificados.parquet", lambda: _gravar(con, f"""
        WITH rep AS MATERIALIZED (SELECT basico FROM {empresas} GROUP BY basico HAVING count(*) > 1),
        emp AS (SELECT * FROM {empresas} WHERE basico NOT IN (SELECT basico FROM rep)
          UNION ALL SELECT DISTINCT ON (basico) * FROM {empresas} WHERE basico IN (SELECT basico FROM rep))
        SELECT a.* EXCLUDE (basico) REPLACE (coalesce(mu.uf, a.uf) AS uf), a.basico, e.razao, e.natureza, e.porte, e.capital, coalesce(s.simples, false) AS simples,
          CASE WHEN coalesce(s.mei, false) THEN 'mei'
               WHEN e.natureza IN ('2135', '2305') OR e.natureza LIKE '4%' THEN 'pn'
               ELSE 'pj' END AS tipo
        FROM (SELECT DISTINCT ON (cnpj) * FROM read_parquet('{saida}/ativos/*.parquet') WHERE cnpj_ok(cnpj)) a
        JOIN emp e USING (basico)
        LEFT JOIN read_parquet('{saida}/simples.parquet') s USING (basico)
        LEFT JOIN read_json('{MUNICIPIOS}') mu ON mu.tom = a.tom""", saida / "classificados.parquet"))

    provedores = ",".join(f"'{p}'" for p in PROVEDORES)
    etapa("vendaveis", saida / "vendaveis.parquet", lambda: _gravar(con, f"""
        WITH c AS (SELECT * FROM read_parquet('{saida}/classificados.parquet') WHERE tipo <> 'mei'),
        fones AS (SELECT fone, count(DISTINCT basico) AS n FROM (
            SELECT fone1 AS fone, basico FROM c UNION ALL SELECT fone2, basico FROM c) WHERE fone IS NOT NULL GROUP BY 1
            HAVING n >= {EMPRESAS_POR_CONTATO_CONTADOR}),
        mails AS (SELECT email, count(DISTINCT basico) AS n FROM c WHERE email IS NOT NULL GROUP BY 1
            HAVING n >= {EMPRESAS_POR_CONTATO_CONTADOR}),
        filiais AS (SELECT basico, count(*) AS n FROM c GROUP BY 1)
        SELECT c.cnpj, c.uf, c.tom, c.cnae, c.cnae_sec, c.tipo = 'pn' AS pn, c.porte, c.capital, c.simples, c.matriz,
          c.inicio, filiais.n AS unidades, c.natureza,
          CASE WHEN c.tipo = 'pj' THEN sem_cpf(c.razao) END AS razao,
          CASE WHEN c.tipo = 'pj' THEN sem_cpf(c.fantasia) END AS fantasia,
          CASE WHEN c.tipo = 'pj' THEN c.fone1 END AS fone1,
          CASE WHEN c.tipo = 'pj' AND c.fone2 IS DISTINCT FROM c.fone1 THEN c.fone2 END AS fone2,
          c.tipo = 'pj' AND f.n IS NOT NULL AS fone_contador,
          CASE WHEN c.tipo = 'pj' THEN c.email END AS email,
          CASE WHEN c.tipo <> 'pj' OR c.email IS NULL THEN NULL
               WHEN split_part(c.email, '@', 2) IN ({provedores}) THEN 'gratuito' ELSE 'proprio' END AS email_tipo,
          c.tipo = 'pj' AND c.email IS NOT NULL AND
            (m.n IS NOT NULL OR regexp_matches(c.email, 'contab|contad|contabil|escritorio')) AS email_contador,
          -- Rua e número da pessoa natural são usados só para achar o setor, em arquivo que não é publicado.
          c.tipo_log, c.logradouro, c.numero, c.cep, c.bairro
        FROM c JOIN filiais USING (basico) LEFT JOIN fones f ON f.fone = c.fone1 LEFT JOIN mails m ON m.email = c.email
        """, saida / "vendaveis.parquet"))

    resumo = resumir(con, saida, mes)
    resumo["tempos_s"] = tempos
    antigo = saida / "resumo.json"
    if antigo.exists():
        resumo["tempos_s"] = {**json.loads(antigo.read_text())["tempos_s"], **tempos}
    antigo.write_text(json.dumps(resumo, ensure_ascii=False, indent=2))
    return resumo


def resumir(con: duckdb.DuckDBPyConnection, saida: Path, mes: str) -> dict:
    por_uf = con.execute(f"""
        SELECT uf, count(*), count(*) FILTER (tipo = 'mei'), count(*) FILTER (tipo = 'pn'), count(*) FILTER (tipo = 'pj'),
          count(*) FILTER (tipo <> 'mei' AND cnae LIKE '56%'), count(*) FILTER (tipo = 'mei' AND cnae LIKE '56%')
        FROM read_parquet('{saida}/classificados.parquet') GROUP BY uf ORDER BY uf""").fetchall()
    ufs = {
        uf: {"ativos": a, "mei": m, "pn": p, "pj": j, "vendaveis": p + j, "alimentacao": f, "alimentacao_mei": fm}
        for uf, a, m, p, j, f, fm in por_uf
    }
    contato = con.execute(f"""SELECT count(*) FILTER (fone1 IS NOT NULL OR fone2 IS NOT NULL), count(*) FILTER (email IS NOT NULL),
        count(*) FILTER (fone_contador), count(*) FILTER (email_contador), count(*) FILTER (email_tipo = 'proprio')
        FROM read_parquet('{saida}/vendaveis.parquet')""").fetchone()
    return {
        "mes": mes,
        "ufs": ufs,
        "brasil": {k: sum(u[k] for u in ufs.values()) for k in next(iter(ufs.values()))} if ufs else {},
        "contato": dict(zip(["com_telefone", "com_email", "telefone_contador", "email_contador", "email_proprio"], contato)),
    }


def portas(con: duckdb.DuckDBPyConnection, vendaveis: str, classificados: str) -> dict[str, int]:
    """Contagens que precisam ser zero para publicar."""
    q = lambda s: con.execute(s).fetchone()[0]  # noqa: E731
    v, c = f"read_parquet('{vendaveis}')", f"read_parquet('{classificados}')"
    return {
        "mei_na_base": q(f"SELECT count(*) FROM {v} JOIN {c} m USING (cnpj) WHERE m.tipo = 'mei'"),
        "pessoa_natural_com_nome_ou_contato": q(
            f"SELECT count(*) FROM {v} WHERE pn AND coalesce(razao, fantasia, fone1, fone2, email) IS NOT NULL"
        ),
        "cpf_em_nome": q(
            f"SELECT count(*) FROM {v} WHERE regexp_matches(coalesce(razao, '') || ' ' || coalesce(fantasia, ''), "
            r"'(^|[^0-9])[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}($|[^0-9])')"
        ),
        "uf_diferente_do_municipio": q(f"SELECT count(*) FROM {c} e JOIN read_json('{MUNICIPIOS}') m ON m.tom = e.tom WHERE m.uf <> e.uf"),
        "cnpj_repetido": q(f"SELECT count(*) - count(DISTINCT cnpj) FROM {v}"),
    }
