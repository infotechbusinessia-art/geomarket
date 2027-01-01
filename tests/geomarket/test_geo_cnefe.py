"""Regras novas do CNEFE em geo.localizar, com dados sintéticos e sem rede."""

import json
from pathlib import Path

import duckdb
import pandas as pd

from geomarket import geo, receita

REF = Path(__file__).parents[2] / "data" / "ref"


def _mun():
    ms = json.loads((REF / "municipios.json").read_text())
    m = next(x for x in ms if x["uf"] == "AC")
    return int(m["tom"]), int(m["ibge"])


def _preparar(tmp_path, empresas, pontos):
    tom, ibge = _mun()
    con = receita.conectar("1GB")
    con.execute(geo.macros())
    emp = pd.DataFrame([{"cnpj": c, "uf": "AC", "tom": tom, "logradouro": lg, "numero": n, "cep": cep, "bairro": b, "tipo": tp}
                        for c, lg, n, cep, b, tp in empresas])
    emp.to_parquet(tmp_path / "classificados.parquet")
    pt = pd.DataFrame([{"mun": ibge, "cep": cep, "rua": rua, "numero": n, "bairro": b, "setor": "s" + str(i), "lat": la, "lon": lo, "n": 1}
                       for i, (cep, rua, n, b, la, lo) in enumerate(pontos)])
    con.register("pt", pt)
    con.execute(f"COPY (SELECT mun, cep, chave_rua(rua) AS rua, numero, chave_bairro(bairro) AS bairro, setor, lat, lon, n FROM pt) TO '{tmp_path}/cnefe.parquet' (FORMAT parquet)")
    geo.localizar(con, "AC", str(tmp_path / "classificados.parquet"), tmp_path / "cnefe.parquet", REF / "municipios.json", tmp_path / "local.parquet")
    return pd.read_parquet(tmp_path / "local.parquet").set_index("cnpj")


def _rua_sao_joao():
    # Rua São João: CEP 69900010, números 10..200; mesmo nome em outro bairro distante com outro CEP.
    pts = [(69900010, "SAO JOAO", n, "CENTRO", -9.9700 - k * 0.0001, -67.8100) for k, n in enumerate(range(10, 201, 10))]
    pts += [(69900090, "SAO JOAO", n, "LONGE", -9.7000 - k * 0.0001, -67.5000) for k, n in enumerate(range(300, 400, 10))]
    pts += [(69900020, "PRESIDENTE BRASIL", n, "BOSQUE", -9.9600, -67.8200 - k * 0.0001) for k, n in enumerate([100, 120, 140])]
    pts += [(69900030, "DAS FLORES", n, "FLORES", -9.9500 - k * 0.0001, -67.8300) for k, n in enumerate([5, 15, 25])]
    return pts


def test_cascata_vizinho_centro_da_rua_e_grafia(tmp_path):
    empresas = [
        ("A", "R. São João", "50", "69900010", "Centro", "pj"),
        ("B", "RUA SAO JOAO", "54", "69900010", "CENTRO", "pj"),
        ("C", "RUA SAO JOAO", "SN", "69900010", "CENTRO", "pj"),
        ("D", "AV PRES BRASIL", "120", "69900020", "BOSQUE", "pj"),
        ("E", "TV DAS FLORS", "15", "69900030", "FLORES", "pj"),
        ("F", "RUA INEXISTENTE", "9", "69900020", "BOSQUE", "pj"),
        ("G", "RUA INEXISTENTE", "9", "69999999", "FLORES", "pj"),
        ("H", "RUA INEXISTENTE", "9", "69999999", "NADA", "pj"),
        # mesmo nome de rua, outro CEP, mesmo bairro: vizinho pelo bairro
        ("J", "RUA SAO JOAO", "64", "69900011", "CENTRO", "pj"),
    ]
    r = _preparar(tmp_path, empresas, _rua_sao_joao())
    assert r.loc["A", "nivel"] == 1
    assert r.loc["B", "nivel"] == 2
    assert r.loc["C", "nivel"] == 2  # centro da rua agora é nível 2
    assert r.loc["D", "nivel"] == 1
    assert r.loc["E", "nivel"] in (1, 2)  # grafia aproximada dentro do CEP
    assert r.loc["F", "nivel"] == 3
    assert r.loc["G", "nivel"] == 4
    assert r.loc["H", "nivel"] == 5 and pd.isna(r.loc["H", "lat"])
    assert r.loc["J", "nivel"] == 2


def test_pessoa_natural_nunca_melhor_que_bairro(tmp_path):
    empresas = [
        ("P", "RUA SAO JOAO", "50", "69900010", "CENTRO", "pn"),
        ("Q", "RUA INEXISTENTE", "9", "69999999", "NADA", "pn"),
        ("A", "RUA SAO JOAO", "50", "69900010", "CENTRO", "pj"),
    ]
    r = _preparar(tmp_path, empresas, _rua_sao_joao())
    assert r.loc["A", "nivel"] == 1
    assert r.loc["P", "nivel"] == 4 and r.loc["P", "setor"] is not None  # setor continua para uso interno
    assert r.loc["Q", "nivel"] == 5
