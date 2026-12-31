"""População, domicílios e famílias por classe de renda da POF em cada setor censitário.

O Censo 2022 publica por setor só a renda do responsável (média e mediana). A renda da família vem em três passos:
  1. média e mediana do responsável viram uma distribuição lognormal por setor;
  2. a renda domiciliar da área de ponderação (amostra do Censo) corrige o nível de renda do setor;
  3. as famílias por classe são ajustadas para somar, em cada UF, o que a POF 2024-2025 encontrou.

`validar` mede o erro do passo 1 sem usar o passo 2: é a margem usada nas faixas do site.
"""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
from scipy.optimize import least_squares
from scipy.stats import norm

from . import fontes, pof

N = len(pof.CLASSES)
LN_LIMITES = np.log(pof.LIMITES)


def _extrair_csv(zip_: Path, pasta: Path) -> Path:
    pasta.mkdir(parents=True, exist_ok=True)
    alvo = pasta / f"{zip_.stem}.csv"
    with zipfile.ZipFile(zip_) as z, z.open(z.namelist()[0]) as origem, open(alvo, "w", encoding="utf-8") as f:
        for bloco in io.TextIOWrapper(origem, "cp1252", errors="replace", newline=""):
            f.write(bloco)
    return alvo


def _unico(pasta: Path, padrao: str) -> Path:
    achados = sorted(pasta.glob(padrao))
    if not achados:
        raise FileNotFoundError(f"{padrao} em {pasta}")
    return achados[-1]


def populacao_2026(ibge: Path) -> pd.DataFrame:
    df = pd.read_excel(_unico(ibge / "populacao", "POP2026*.xlsx"), sheet_name="MUNICÍPIOS", header=None, dtype=str)
    df = df[df[1].fillna("").str.fullmatch(r"\d{2}") & df[2].fillna("").str.fullmatch(r"\d{5}")]
    pop = df[4].str.replace(r"\(.*?\)", "", regex=True).str.replace(r"\D", "", regex=True).astype(int)
    return pd.DataFrame({"mun": (df[1] + df[2]).astype(int), "pop2026": pop})


def carregar(ibge: Path, trabalho: Path) -> pd.DataFrame:
    """Um registro por setor, com a área de ponderação e a renda per capita dela."""
    censo = ibge / "censo"
    basico = _extrair_csv(_unico(censo, "Agregados_por_setores_basico_BR_*.zip"), trabalho)
    renda = _extrair_csv(_unico(censo, "Agregados_por_setores_renda_responsavel_BR_*.zip"), trabalho)
    con = duckdb.connect()
    n = lambda c: f"try_cast(replace({c}, ',', '.') AS DOUBLE)"  # noqa: E731
    ler = lambda f: f"read_csv('{f}', delim=';', header=true, all_varchar=true, quote='\"')"  # noqa: E731
    s = con.execute(f"""
        SELECT b.CD_SETOR AS setor, try_cast(b.CD_MUN AS INTEGER) AS mun, b.CD_UF AS cod_uf, b.SITUACAO = 'Urbana' AS urbano,
          CASE WHEN b.CD_BAIRRO NOT IN ('', '.') THEN b.CD_BAIRRO WHEN b.CD_SUBDIST NOT IN ('', '.') AND coalesce(b.NM_SUBDIST, '') NOT IN ('', '.')
            THEN b.CD_SUBDIST ELSE b.CD_DIST END AS area,
          CASE WHEN b.CD_BAIRRO NOT IN ('', '.') THEN b.NM_BAIRRO WHEN b.CD_SUBDIST NOT IN ('', '.') AND coalesce(b.NM_SUBDIST, '') NOT IN ('', '.')
            THEN b.NM_SUBDIST ELSE b.NM_DIST END AS nome_area,
          coalesce({n('b.v0001')}, 0) AS pop, coalesce({n('b.v0007')}, 0) AS dom, {n('r.V06001')} AS responsaveis,
          {n('r.V06004')} AS media, {n('r.V06006')} AS mediana
        FROM {ler(basico)} b LEFT JOIN {ler(renda)} r ON r.CD_SETOR = b.CD_SETOR WHERE regexp_full_match(b.CD_MUN, '[0-9]{{7}}') ORDER BY 1""").df()
    ap = pd.read_excel(censo / "composicao_ap.xlsx", header=0, dtype=str).iloc[:, [0, 2]].set_axis(["setor", "ap"], axis=1)
    with zipfile.ZipFile(_unico(censo, "tabelas_xlsx_*.zip")) as z:
        nome = next(x for x in z.namelist() if x.endswith("Tab8_3.xlsx"))
        t = pd.read_excel(z.open(nome), header=None, dtype=str).iloc[5:, [2, 7, 4]].set_axis(["ap", "pc_ap", "pessoas_ap"], axis=1)
    t = t[t.ap.fillna("").str.fullmatch(r"\d{10}")].astype({"pc_ap": float, "pessoas_ap": float})
    s = s.merge(ap.drop_duplicates("setor"), on="setor", how="left").merge(t, on="ap", how="left")
    s = s.merge(populacao_2026(ibge), on="mun", how="left")
    if s.pop2026.isna().any():
        raise ValueError(f"municípios sem estimativa 2026: {s[s.pop2026.isna()].mun.unique()}")
    s["uf"] = s.cod_uf.map(fontes.UF_POR_CODIGO)
    # Setor sem renda publicada (sigilo ou poucos domicílios) usa a mediana da área, do município ou da UF.
    for col in ("media", "mediana"):
        s[col] = s[col].where(s[col] > 0)
        for chave in ("ap", "mun", "uf"):
            s[col] = s[col].fillna(s.groupby(chave)[col].transform("median"))
    return s


def _distribuicao(s: pd.DataFrame, nivel: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    sigma = np.sqrt(np.clip(2 * np.log(np.maximum(s.media / s.mediana, 1.0)), 0.45**2, 1.2**2)).to_numpy()
    mu = np.log(s.media.to_numpy() * nivel) - sigma**2 / 2
    return mu, sigma


def _classes(mu: np.ndarray, sigma: np.ndarray) -> np.ndarray:
    f = norm.cdf((LN_LIMITES[None, :] - mu[:, None]) / sigma[:, None])
    return np.diff(np.hstack([np.zeros((len(mu), 1)), f, np.ones((len(mu), 1))]), axis=1)


def renda_ap(s: pd.DataFrame) -> pd.DataFrame:
    """Renda do responsável e renda domiciliar total observadas em cada área de ponderação."""
    g = s[(s.dom > 0) & s.pc_ap.notna()].assign(rd=lambda d: d.media * d.dom).groupby("ap")
    a = pd.DataFrame({"mun": g.mun.first(), "uf": g.uf.first(), "dom": g.dom.sum(), "pop": g["pop"].sum(), "resp": g.rd.sum() / g.dom.sum(), "pc": g.pc_ap.first()})
    a["domiciliar"] = a.pc * a["pop"] / a.dom
    a["razao"] = a.domiciliar / a.resp
    return a


def validar(s: pd.DataFrame) -> dict:
    """Erro de prever a renda domiciliar da área de ponderação só com a renda do responsável e a razão média da UF."""
    a = renda_ap(s)
    uf = a.groupby("uf").apply(lambda d: (d.domiciliar * d.dom).sum() / (d.resp * d.dom).sum(), include_groups=False)
    erro = np.log(a.resp * a.uf.map(uf) / a.domiciliar)
    peso = a.dom / a.dom.sum()
    corr = np.corrcoef(np.log(a.resp), np.log(a.domiciliar))[0, 1]
    q = np.sort(np.abs(erro))
    return {"areas": len(a), "correlacao_log": round(float(corr), 3), "erro_tipico": round(float(np.sqrt((erro**2 * peso).sum())), 3),
            "erro_80pct_das_areas": round(float(q[int(0.8 * len(q))]), 3)}  # fmt: skip


def estimar(s: pd.DataFrame, coef: dict) -> tuple[pd.DataFrame, dict]:
    a = renda_ap(s)
    media_uf = a.groupby("uf").apply(lambda d: (d.domiciliar * d.dom).sum() / (d.resp * d.dom).sum(), include_groups=False)
    razao = s.ap.map(a.razao).fillna(s.uf.map(media_uf)).clip(0.8, 3.5).to_numpy()
    saida = np.zeros((len(s), N))
    ajuste = {}
    for uf in fontes.UFS:
        q = (s.uf == uf).to_numpy() & (s.dom > 0).to_numpy()
        alvo = np.array(coef["ufs"][uf]["familias"], dtype=float)
        alvo /= alvo.sum()
        mu, sigma = _distribuicao(s[q], razao[q])
        w = s.dom.to_numpy()[q]
        w = w / w.sum()
        r = least_squares(lambda p: w @ _classes(mu + p[0], sigma * p[1]) - alvo, [0.2, 1.1], bounds=([-1, 0.4], [1.5, 2.5]))
        c = _classes(mu + r.x[0], sigma * r.x[1])
        antes = float(np.abs(w @ c - alvo).max())
        for _ in range(30):  # ajuste proporcional: classes somam a POF da UF, setor soma os seus domicílios
            c *= alvo / np.maximum(w @ c, 1e-12)
            c /= c.sum(axis=1, keepdims=True)
        saida[q] = c
        ajuste[uf] = {"nivel": round(float(np.exp(r.x[0])), 3), "dispersao": round(float(r.x[1]), 3), "maior_diferenca_antes": round(antes, 4),
                      "maior_diferenca_depois": round(float(np.abs(w @ c - alvo).max()), 5)}  # fmt: skip
    cresce = s.pop2026 / s.groupby("mun")["pop"].transform("sum")
    f = pd.DataFrame(saida * (s.dom * cresce).to_numpy()[:, None], columns=[f"f{k}" for k in range(N)], index=s.index)
    out = pd.concat([s[["setor", "uf", "mun", "urbano", "area", "nome_area"]], f], axis=1)
    out["pop"] = s["pop"] * cresce
    out["dom"] = s.dom * cresce
    # Renda per capita do setor: nível da área de ponderação, distribuído pela renda do responsável. Em reais de 2022.
    per_capita = s.media * razao * s.dom / s["pop"].where(s["pop"] > 0)
    out["renda_pc"] = per_capita.where(s.dom > 0)
    return out, ajuste


def processar(ibge: Path, trabalho: Path, pof_json: Path, destino: Path) -> dict:
    s = carregar(ibge, trabalho / "censo")
    prova = validar(s)
    out, ajuste = estimar(s, json.loads(pof_json.read_text()))
    destino.mkdir(parents=True, exist_ok=True)
    duckdb.connect().execute(f"COPY (SELECT * FROM out) TO '{destino / 'setores.parquet'}' (FORMAT parquet, COMPRESSION zstd)")
    r = {"setores": len(out), "com_moradores": int((out.dom > 0).sum()), "populacao": round(float(out["pop"].sum())),
         "domicilios": round(float(out.dom.sum())), "validacao": prova, "ajuste": ajuste}  # fmt: skip
    (destino / "setores.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    return r
