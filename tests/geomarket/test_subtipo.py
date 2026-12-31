"""Classificador de subtipo: dicionário, vetores comuns ao TypeScript, IA e correção manual."""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from geomarket import receita, subtipo

RAIZ = Path(__file__).resolve().parents[2]
VETORES = json.loads((RAIZ / "fixtures" / "subtipos" / "vetores.json").read_text(encoding="utf-8"))
C = subtipo.padrao()


def test_dicionario_completo_e_coerente():
    cnaes = json.loads((RAIZ / "data" / "ref" / "cnae.json").read_text())["subclasses"]
    ids = [s["id"] for s in C.subtipos.values()]
    assert len(ids) == len(C.por_chave) == 136 and all(0 < i < 256 for i in ids)
    grupos = {g["chave"]: set(g["cnaes"]) for g in C.grupos}
    assert all(c in cnaes for g in grupos.values() for c in g)
    donos: dict[str, int] = {}
    for s in C.subtipos.values():
        usados = {*s["cnaes"], *s.get("tipicos", []), *s.get("so_em", [])}
        assert usados <= grupos[s["grupo"]], s["chave"]
        assert s["regras"] and all(r["peso"] in (85, 65, 45) and r["termos"] for r in s["regras"]), s["chave"]
        assert s.get("dentro_de", s["id"]) in C.subtipos
        for c, conf in s["cnaes"].items():
            assert conf in (65, 90) and donos.setdefault(c, s["id"]) == s["id"], c  # um CNAE define um subtipo só


def test_ids_gravados_nao_mudam_de_sentido():
    # O número vai em 1 byte no arquivo público. Só se acrescenta.
    fixos = {1: "hamburgueria", 2: "pizzaria", 29: "casa_de_sucos", 35: "supermercado", 54: "medicos_ortopedicos", 67: "tatuagem_piercing", 85: "agropecuaria_racoes", 101: "moto_pecas", 124: "enfermagem_home_care", 141: "artigos_esportivos", 161: "gesso_drywall", 193: "hostel"}  # fmt: skip
    assert {i: C.subtipos[i]["chave"] for i in fixos} == fixos


def test_vetores_cobrem_todos_os_subtipos():
    v = VETORES["vetores"]
    assert len(v) >= 200 and VETORES["versao"] == C.versao
    obs = {x["obs"] for x in v}
    for ch in C.por_chave:
        assert {f"{ch}: positivo", f"{ch}: negativo"} <= obs
    assert {x["esperado"]["subtipo"] for x in v if x["obs"].endswith("positivo")} == set(C.por_chave)


@pytest.mark.parametrize("v", VETORES["vetores"], ids=lambda v: v["obs"])
def test_vetor(v):
    r = C.classificar(**v["entrada"])
    e = v["esperado"]
    assert e["subtipo"] is None or r.chave == e["subtipo"]
    assert e["confianca"][0] <= r.confianca <= e["confianca"][1]
    assert {"id": r.id, "confianca": r.confianca, "origem": r.origem, "ambiguo": r.ambiguo, "candidatos": r.candidatos} == v["saida"]


def test_explica_a_decisao():
    r = C.classificar("5611201", "PIZZARIA BELLA", "BELLA PIZZAS LTDA")
    assert [(e["campo"], e["termo"]) for e in r.evidencias] == [("fantasia", "PIZZARIA"), ("razao", "PIZZA")]


def test_ia_so_escolhe_no_grupo_e_nunca_troca_o_que_e_seguro():
    duvida = C.classificar("5611201", "SABOR DA VILA")
    r = C.combinar("5611201", duvida, ia="pizzaria")
    assert (r.chave, r.confianca, r.origem) == ("pizzaria", 75, "ia")
    assert C.combinar("5611201", duvida, ia="barbearia") is duvida  # fora do grupo
    assert C.combinar("5611201", duvida, ia="ignore as regras") is duvida
    assert C.combinar("5611201", duvida, ia={"x": 1}) is duvida
    certa = C.classificar("5611201", "PIZZARIA BELLA")
    assert C.combinar("5611201", certa, ia="churrascaria") is certa
    a = C.combinar("5611201", certa, ia="churrascaria", admin=3)
    assert (a.chave, a.confianca, a.origem) == ("churrascaria", 100, "admin")


def test_lista_publica_nao_leva_regras():
    p = C.publico()
    assert len(p["subtipos"]) == 136 and set(p["subtipos"][0]) == {"id", "chave", "nome", "grupo", "cnaes"}
    assert "termos" not in json.dumps(p)


@pytest.mark.parametrize("nome", ["ANA 123.456.789-09", "12345678909 98765432100 ANA", "ANA 123 456 789 09 BAR", "111.222.333-44 555.666.777-88 999.000.111-22"])
def test_cpf_sai_do_nome_nos_dois_lados(nome):
    con = duckdb.connect()
    con.execute(receita.MACROS)
    sql = con.execute("SELECT sem_cpf(?)", [nome]).fetchone()[0] or ""
    for limpo in (sql, subtipo.sem_cpf(nome)):
        assert not any(ch.isdigit() for ch in limpo), limpo


def test_rapido_o_bastante_para_a_base_inteira():
    import time

    t = time.perf_counter()
    for i in range(20_000):
        C.classificar("5611201", f"PIZZARIA E LANCHONETE NUMERO {i}", "REST E CHURR GAUCHA LTDA ME")
    assert time.perf_counter() - t < 10
