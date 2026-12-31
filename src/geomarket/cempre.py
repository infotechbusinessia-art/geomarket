"""Compara as empresas ativas na Receita com as que o CEMPRE 2024 (IBGE) encontrou em atividade.

A Receita mantém como ativa muita empresa que parou. A razão por categoria diz quanto da contagem costuma estar
operando e aparece no site como aviso; as contagens não são alteradas.
"""

from __future__ import annotations

import json
from pathlib import Path

import duckdb

from .pof import _num


def comparar(categorias: list[dict], vendaveis: Path, destino: Path) -> dict:
    import requests

    url = "https://servicodados.ibge.gov.br/api/v3/agregados/9418"
    meta = requests.get(f"{url}/metadados", timeout=60).json()
    # "56.11-2 Restaurantes..." -> 56112
    classes = {c["nome"].split(" ")[0].replace(".", "").replace("-", ""): c["id"] for c in meta["classificacoes"][0]["categorias"]}
    usadas = sorted({s[:5] for c in categorias for s in c["compradores"] + c["concorrentes"]})
    faltam = [c for c in usadas if c not in classes]
    if faltam:
        raise ValueError(f"classes sem CEMPRE: {faltam}")
    r = requests.get(
        f"{url}/periodos/2024/variaveis/2585",
        params={"localidades": "N1[all]", "classificacao": f"12762[{','.join(str(classes[c]) for c in usadas)}]"},
        timeout=120,
    ).json()
    por_id = {v: k for k, v in classes.items()}
    ibge = {por_id[int(next(iter(x["classificacoes"][0]["categoria"])))]: _num(x["series"][0]["serie"]["2024"]) for x in r[0]["resultados"]}
    receita = dict(
        duckdb.connect()
        .execute(f"SELECT left(cnae, 5), count(DISTINCT left(cnpj, 8)) FROM read_parquet('{vendaveis}') WHERE matriz GROUP BY 1")
        .fetchall()
    )
    saida = {}
    for c in categorias:
        saida[c["id"]] = {}
        for papel in ("compradores", "concorrentes"):
            cl = {s[:5] for s in c[papel]}
            if cl:
                a, b = sum(receita.get(x, 0) for x in cl), sum(ibge.get(x, 0) for x in cl)
                saida[c["id"]][papel] = {"receita": a, "cempre": round(b), "razao": round(b / a, 2) if a else None}
    destino.write_text(json.dumps(saida, ensure_ascii=False, indent=1))
    return saida
