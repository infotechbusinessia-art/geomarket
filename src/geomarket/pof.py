"""Quanto cada família gasta por mês em cada categoria, por UF e classe de renda (POF 2024-2025).

Calculado dos microdados, com o mesmo procedimento da memória de cálculo do IBGE, e conferido contra as tabelas
publicadas por UF (`conferir`). O erro amostral vem dos 200 pesos de replicação da própria pesquisa.

Preços: maio de 2025. É o único mês em que o deflator dos microdados vale exatamente 1 (`mes_referencia`).
"""

from __future__ import annotations

import json
import re
import unicodedata
import warnings
import zipfile
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd

from . import fontes

warnings.filterwarnings("ignore", message=".*xlrd.*")

# Limites da POF 2024-2025: 2, 3, 6, 10, 15 e 25 salários mínimos de R$ 1.518.
LIMITES = [3036, 4554, 9108, 15180, 22770, 37950]
CLASSES = ["até 2 SM", "2 a 3 SM", "3 a 6 SM", "6 a 10 SM", "10 a 15 SM", "15 a 25 SM", "mais de 25 SM"]
CV_MEIO_PESO = 0.15  # com CV de 15%, a célula da UF pesa metade e a estimativa sintética a outra metade

CAMPOS = {
    "MORADOR": {"uf": (1, 2), "upa": (8, 9), "dom": (17, 2), "uc": (19, 1), "cond": (22, 2), "peso": (43, 14),
                "renda": (57, 10)},
    "DESPESA_COLETIVA": {"upa": (8, 9), "dom": (17, 2), "uc": (19, 1), "quadro": (20, 2), "item": (24, 8),
                         "meses": (46, 2), "valor": (70, 10), "fator": (91, 2)},
    "CADERNETA_COLETIVA": {"upa": (8, 9), "dom": (17, 2), "uc": (19, 1), "quadro": (20, 2), "item": (27, 8),
                           "valor": (59, 10), "fator": (70, 2)},
    "DESPESA_INDIVIDUAL": {"upa": (8, 9), "dom": (17, 2), "uc": (19, 1), "quadro": (22, 2), "item": (26, 8),
                           "meses": (48, 2), "valor": (62, 10), "fator": (73, 2)},
}  # fmt: skip
QUADROS_COM_MESES = {"DESPESA_COLETIVA": (7, 9), "DESPESA_INDIVIDUAL": (23, 25, 28, 29, 30, 31, 33)}


def _ler(con: duckdb.DuckDBPyConnection, arquivo: Path, campos: dict[str, tuple[int, int]]) -> str:
    sel = ", ".join(f"try_cast(trim(substr(l, {i}, {n})) AS DOUBLE) AS {c}" for c, (i, n) in campos.items())
    return (
        f"SELECT {sel} FROM read_csv('{arquivo}', delim='\\x01', quote='', escape='', header=false, "
        f"auto_detect=false, encoding='latin-1', columns={{'l': 'VARCHAR'}})"
    )


def extrair(d: Path, destino: Path) -> Path:
    if not (destino / "MORADOR.txt").exists():
        destino.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(d / "Dados_20261127.zip") as z:
            z.extractall(destino)
    return destino


def tradutores(d: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    with zipfile.ZipFile(d / "Tradutores_das_Tabelas.zip") as z:
        por_nome = {n: n for n in z.namelist()}
        alim = next(n for n in por_nome if "Alimenta" in n)
        geral = next(n for n in por_nome if "Geral" in n)
        return pd.read_excel(z.open(alim)), pd.read_excel(z.open(geral))


def itens_da_categoria(cat: dict, alim: pd.DataFrame, geral: pd.DataFrame) -> set[int]:
    p = cat["pof"]
    itens: set[int] = set(p.get("itens", []))
    if "alimentacao" in p:
        itens |= set(alim[alim.NIVEL_3.isin(p["alimentacao"])].CODIGO)
    if "alimentacao2" in p:
        itens |= set(alim[alim.NIVEL_2.isin(p["alimentacao2"])].CODIGO)
    if "geral" in p:
        achados = geral[geral.DESCRICAO_4.isin(p["geral"])]
        faltam = set(p["geral"]) - set(achados.DESCRICAO_4)
        if faltam:
            raise ValueError(f"{cat['id']}: linhas da POF não encontradas: {faltam}")
        itens |= set(achados.CODIGO)
    for a, b in p.get("itens_faixa", []):
        itens |= set(geral[(geral.CODIGO >= a) & (geral.CODIGO <= b)].CODIGO)
    itens -= set(p.get("menos_itens", []))
    if not itens:
        raise ValueError(f"{cat['id']}: sem itens na POF")
    return {int(i) for i in itens}


class Microdados:
    """Famílias (unidades de consumo) com peso, classe e pesos de replicação, mais as despesas mensais."""

    def __init__(self, pasta: Path):
        con = duckdb.connect()
        uc = con.execute(f"""
            SELECT uf::INT AS uf, upa::BIGINT AS upa, dom::INT AS dom, uc::INT AS uc, any_value(peso) AS peso,
              any_value(renda) AS renda, count(*) FILTER (cond NOT IN (18, 19)) AS pessoas
            FROM ({_ler(con, pasta / 'MORADOR.txt', CAMPOS['MORADOR'])}) GROUP BY ALL ORDER BY upa, dom, uc""").df()
        uc["classe"] = np.searchsorted(LIMITES, uc.renda.to_numpy(), side="left")
        uc["i"] = np.arange(len(uc))
        self.uc = uc
        partes = []
        for arq in ("DESPESA_COLETIVA", "CADERNETA_COLETIVA", "DESPESA_INDIVIDUAL"):
            q = QUADROS_COM_MESES.get(arq)
            meses = f"CASE WHEN quadro IN {q} THEN meses ELSE 1 END" if q else "1"
            partes.append(
                f"SELECT upa, dom, uc, item, valor * fator * {meses} / 12 AS v "
                f"FROM ({_ler(con, pasta / f'{arq}.txt', CAMPOS[arq])})"
            )
        con.register("familias", uc[["upa", "dom", "uc", "i"]])
        self.despesas = con.execute(
            f"SELECT f.i, (item // 100)::INT AS item, sum(v) AS v FROM ({' UNION ALL '.join(partes)}) d "
            "JOIN familias f USING (upa, dom, uc) WHERE v IS NOT NULL GROUP BY ALL"
        ).df()
        reps = ", ".join(f"try_cast(substr(l, {12 + 15 * k}, 15) AS DOUBLE) AS r{k}" for k in range(200))
        r = con.execute(
            f"SELECT try_cast(substr(l, 1, 9) AS BIGINT) AS upa, try_cast(substr(l, 10, 2) AS INT) AS dom, {reps} "
            f"FROM read_csv('{pasta / 'PESOS_REPLICACAO.txt'}', delim='\\x01', quote='', escape='', header=false, "
            "auto_detect=false, columns={'l': 'VARCHAR'}, max_line_size=10000)"
        ).df()
        j = uc[["upa", "dom"]].merge(r, on=["upa", "dom"], how="left")
        self.replicas = j.iloc[:, 2:].to_numpy(dtype=np.float32)
        if np.isnan(self.replicas).any():
            raise ValueError("famílias sem peso de replicação")

    def matriz(self, conjuntos: list[set[int]]) -> np.ndarray:
        """Gasto mensal de cada família em cada conjunto de itens."""
        m = np.zeros((len(self.uc), len(conjuntos)))
        for k, itens in enumerate(conjuntos):
            d = self.despesas[self.despesas["item"].isin(itens)]
            np.add.at(m[:, k], d.i.to_numpy(), d.v.to_numpy())
        return m


def _media_e_erro(m: np.ndarray, peso: np.ndarray, reps: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    media = peso @ m / peso.sum()
    amostras = (reps.T @ m) / reps.sum(axis=0)[:, None]
    return media, amostras.std(axis=0)


def coeficientes(micro: Microdados, categorias: list[dict], alim: pd.DataFrame, geral: pd.DataFrame) -> dict:
    """R$ por família por mês: valor composto e erro relativo, para UF × classe × categoria."""
    m = micro.matriz([itens_da_categoria(c, alim, geral) for c in categorias])
    peso, uf, cl = micro.uc.peso.to_numpy(), micro.uc.uf.to_numpy(), micro.uc.classe.to_numpy()
    n = len(CLASSES)
    brasil = np.array([_media_e_erro(m[cl == k], peso[cl == k], micro.replicas[cl == k])[0] for k in range(n)])
    saida: dict[str, dict] = {}
    for sigla, cod in fontes.UFS.items():
        s = uf == int(cod)
        familias = np.array([peso[s & (cl == k)].sum() for k in range(n)])
        total, erro_total = _media_e_erro(m[s], peso[s], micro.replicas[s])
        # Sintética: perfil nacional por classe, ajustado ao nível de gasto da UF.
        nivel = total / np.maximum(familias @ brasil / familias.sum(), 1e-9)
        cv_total = erro_total / np.maximum(total, 1e-9)
        coef, cv = np.zeros((n, m.shape[1])), np.zeros((n, m.shape[1]))
        for k in range(n):
            q = s & (cl == k)
            sint = brasil[k] * nivel
            if q.sum() < 10:
                coef[k], cv[k] = sint, np.hypot(cv_total, 0.10)
                continue
            direto, erro = _media_e_erro(m[q], peso[q], micro.replicas[q])
            cvd = erro / np.maximum(direto, 1e-9)
            w = CV_MEIO_PESO**2 / (CV_MEIO_PESO**2 + cvd**2)
            coef[k] = w * direto + (1 - w) * sint
            cv[k] = np.sqrt((w * cvd) ** 2 + ((1 - w) * np.hypot(cv_total, 0.10)) ** 2)
        # O total da UF continua igual ao da pesquisa.
        coef *= total / np.maximum(familias @ coef / familias.sum(), 1e-9)
        saida[sigla] = {
            "familias": familias.round().astype(int).tolist(),
            "moradores": round(float((peso[s] * micro.uc.pessoas.to_numpy()[s]).sum() / peso[s].sum()), 2),
            "coef": np.round(coef, 2).T.tolist(),
            "cv": np.round(cv, 3).T.tolist(),
            "media": np.round(total, 2).tolist(),
            "cv_media": np.round(cv_total, 3).tolist(),
        }
    return saida


def _num(v: object) -> float:
    try:
        return float(v)  # '-' é zero nas tabelas do IBGE
    except (TypeError, ValueError):
        return 0.0


def tabela_uf(d: Path, uf: str) -> dict[str, list[float]]:
    """Linhas da tabela oficial de alimentação da UF: rótulo -> [total, 7 classes]."""
    with zipfile.ZipFile(d / "Unidades_da_Federacao_XLSX.zip") as z:
        nome = next(n for n in z.namelist() if f"UF {fontes.UFS[uf]} " in n)
        df = pd.read_excel(z.open(nome), sheet_name=f"1.3.{fontes.UFS[uf]}.3", header=None)
    return {str(r[0]).strip(): [_num(x) for x in r[1:9]] for r in df.iloc[8:].itertuples(index=False) if pd.notna(r[1])}


def conferir(micro: Microdados, d: Path, alim: pd.DataFrame) -> dict:
    """Refaz linhas das 27 tabelas oficiais e devolve a maior diferença."""
    linhas = {"Alimentação no domicílio": alim.NIVEL_1 == 1, "Alimentação fora do domicílio": alim.NIVEL_1 == 2,
              "Aves e ovos": alim.NIVEL_2 == 108, "Bebidas e infusões": alim.NIVEL_2 == 112,
              "Carne de boi de primeira": alim.NIVEL_3 == 1071, "Queijos": alim.NIVEL_3 == 1093}  # fmt: skip
    m = micro.matriz([set(alim[f].CODIGO.astype(int)) for f in linhas.values()])
    peso, uf, cl = micro.uc.peso.to_numpy(), micro.uc.uf.to_numpy(), micro.uc.classe.to_numpy()
    pior, comparadas, dif_familias = 0.0, 0, 0.0
    for sigla, cod in fontes.UFS.items():
        t = tabela_uf(d, sigla)
        for k in range(8):
            q = (uf == int(cod)) & ((cl == k - 1) if k else True)
            if not q.any():
                continue
            nossos = peso[q] @ m[q] / peso[q].sum()
            dif_familias = max(dif_familias, abs(peso[q].sum() - t["Número de famílias"][k]) / t["Número de famílias"][k])
            for j, nome in enumerate(linhas):
                pior = max(pior, abs(nossos[j] - t[nome][k]))
                comparadas += 1
    return {"celulas": comparadas, "maior_diferenca_reais": round(pior, 3), "maior_diferenca_familias": round(dif_familias, 6)}


def mes_referencia(pasta: Path) -> int:
    """Mês em que o deflator do aluguel estimado vale 1 para todas as famílias."""
    con = duckdb.connect()
    r = con.execute(
        f"SELECT mes FROM ({_ler(con, pasta / 'ALUGUEL_ESTIMADO.txt', {'mes': (42, 2), 'defl': (46, 12)})}) "
        "WHERE defl IS NOT NULL GROUP BY mes HAVING min(defl) = 1 AND max(defl) = 1"
    ).fetchall()
    if len(r) != 1:
        raise ValueError(f"mês de referência ambíguo: {r}")
    return int(r[0][0])


def ipca(categorias: list[dict], ate: str, desde: str = "2025-06") -> tuple[list[float], str]:
    """Inflação acumulada de cada categoria desde a referência da POF e o último mês publicado até `ate`.

    Média ponderada pelo peso de cada item no índice.
    """
    import requests

    meta = requests.get("https://servicodados.ibge.gov.br/api/v3/agregados/7060/metadados", timeout=60).json()
    ids = {c["nome"].split(".")[0]: c["id"] for c in meta["classificacoes"][0]["categorias"]}
    codigos = sorted({k for c in categorias for k in c["ipca"].split()})
    r = requests.get(
        f"https://servicodados.ibge.gov.br/api/v3/agregados/7060/periodos/{desde.replace('-', '')}-{ate.replace('-', '')}/variaveis/63|66",
        params={"localidades": "N1[all]", "classificacao": f"315[{','.join(str(ids[c]) for c in codigos)}]"},
        timeout=120,
    ).json()
    por_id = {v: k for k, v in ids.items()}
    fator: dict[str, float] = {}
    pesos: dict[str, float] = {}
    ultimo = ""
    for var in r:
        for res in var["resultados"]:
            cod = por_id[int(next(iter(res["classificacoes"][0]["categoria"])))]
            serie = {k: _num(v) for k, v in res["series"][0]["serie"].items()}
            if var["id"] == "63":
                fim = max(serie)
                ultimo = ultimo or fim
                if fim != ultimo or len(serie) != len(pd.period_range(desde, f"{fim[:4]}-{fim[4:]}", freq="M")):
                    raise ValueError(f"IPCA {cod}: série incompleta até {fim}")
                fator[cod] = float(np.prod([1 + v / 100 for v in serie.values()]))
            else:
                pesos[cod] = float(np.mean(list(serie.values())))
    por_categoria = []
    for c in categorias:
        ks = c["ipca"].split()
        por_categoria.append(round(sum(fator[k] * pesos[k] for k in ks) / sum(pesos[k] for k in ks), 4))
    return por_categoria, f"{ultimo[:4]}-{ultimo[4:]}"


def corrigir(destino: Path, categorias: list[dict], mes: str) -> str:
    """Leva os preços até o mês da base. O IPCA do mês pode ainda não ter saído: vale o último publicado."""
    dados = json.loads(destino.read_text())
    if dados.get("corrigido_ate") != mes:
        dados["ipca"], dados["corrigido_ate"] = ipca(categorias, mes)
        destino.write_text(json.dumps(dados, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return dados["corrigido_ate"]


def quilos(d: Path, categorias: list[dict]) -> dict[str, dict]:
    """kg por pessoa por ano no domicílio (POF 2017-2018): por UF e fator por classe de renda (Brasil)."""
    limpa = lambda t: re.sub(r"\s+", " ", str(t).replace("\n", " ").replace("- ", "")).strip()  # noqa: E731
    por_uf: dict[str, dict[str, float]] = {}
    chave = lambda t: unicodedata.normalize("NFKD", limpa(t)).encode("ascii", "ignore").decode().lower().replace("-", "").replace(" ", "")  # noqa: E731,E501
    nomes = {chave(n): u for u, n in NOMES_UF.items()}
    for _, df in pd.read_excel(d / "aquisicao_alimentar_por_unidade_da_federacao.xls", sheet_name=None, header=None).items():
        ufs = {}
        for j, v in df.iloc[6].items():
            if chave(v) in nomes:
                ufs[j] = nomes[chave(v)]
        for r in df.itertuples(index=False):
            nome = limpa(r[0])
            for j, u in ufs.items():
                if isinstance(r[j], (int, float)) and pd.notna(r[j]):
                    por_uf.setdefault(u, {}).setdefault(nome, float(r[j]))
    if set(por_uf) != set(NOMES_UF):
        raise ValueError(f"kg: faltam UFs {set(NOMES_UF) - set(por_uf)}")
    df = pd.read_excel(d / "aquisicao_alimentar_por_classe_de_rendimento.xls", sheet_name=0, header=None)
    classe: dict[str, list[float]] = {}
    for r in df.itertuples(index=False):
        if isinstance(r[1], (int, float)) and pd.notna(r[1]):
            classe.setdefault(limpa(r[0]), [_num(x) for x in r[1:8]])
    saida = {}
    for c in categorias:
        if not c.get("kg"):
            continue
        for linha in c["kg"]:
            if linha not in classe:
                raise ValueError(f"kg: linha '{linha}' não existe na tabela")
        total = sum(classe[li][0] for li in c["kg"])
        f = [round(sum(classe[li][k] for li in c["kg"]) / total, 3) for k in range(1, 7)]
        saida[c["id"]] = {
            "uf": {u: round(sum(por_uf[u].get(li, 0.0) for li in c["kg"]), 2) for u in fontes.UFS},
            "classe": f + [f[-1]],  # a pesquisa antiga junta as duas classes mais altas
        }
    return saida


NOMES_UF = {
    "RO": "Rondônia", "AC": "Acre", "AM": "Amazonas", "RR": "Roraima", "PA": "Pará", "AP": "Amapá", "TO": "Tocantins",
    "MA": "Maranhão", "PI": "Piauí", "CE": "Ceará", "RN": "Rio Grande do Norte", "PB": "Paraíba", "PE": "Pernambuco",
    "AL": "Alagoas", "SE": "Sergipe", "BA": "Bahia", "MG": "Minas Gerais", "ES": "Espírito Santo",
    "RJ": "Rio de Janeiro", "SP": "São Paulo", "PR": "Paraná", "SC": "Santa Catarina", "RS": "Rio Grande do Sul",
    "MS": "Mato Grosso do Sul", "MT": "Mato Grosso", "GO": "Goiás", "DF": "Distrito Federal",
}  # fmt: skip


def gerar(ibge: Path, categorias: list[dict], trabalho: Path, destino: Path) -> dict:
    d24, d17 = ibge / "pof2024", ibge / "pof2017"
    pasta = extrair(d24, trabalho / "pof2024")
    if mes_referencia(pasta) != 5:
        raise ValueError("a referência de preços da POF 2024-2025 deveria ser maio")
    micro = Microdados(pasta)
    alim, geral = tradutores(d24)
    prova = conferir(micro, d24, alim)
    if prova["maior_diferenca_reais"] > 0.02 or prova["maior_diferenca_familias"] > 0.0001:
        raise ValueError(f"não bate com as tabelas do IBGE: {prova}")
    saida = {
        "fonte": "IBGE, POF 2024-2025 (microdados) e IPCA",
        "precos_de": "2025-05",
        "classes": CLASSES,
        "limites": LIMITES,
        "categorias": [c["id"] for c in categorias],
        "ufs": coeficientes(micro, categorias, alim, geral),
        "kg": quilos(d17, categorias),
        "conferencia": prova,
    }
    destino.write_text(json.dumps(saida, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return saida
