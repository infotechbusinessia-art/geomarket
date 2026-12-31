import json
from pathlib import Path

import numpy as np
import pytest

from geomarket import geo, receita
from geomarket.etiqueta import _chaves, etiquetas

REF = Path(__file__).parents[2] / "data" / "ref"


@pytest.fixture(scope="module")
def con():
    c = receita.conectar("1GB")
    c.execute(geo.macros())
    return c


@pytest.mark.parametrize(
    "a,b",
    [("AV. DR. JOÃO DA SILVA", "Doutor Joao Silva"), ("R SETE DE SETEMBRO", "7 DE SETEMBRO"), ("STA. RITA", "Santa Rita"), ("Rua 01", "RUA 1")],
)
def test_mesma_rua_escrita_de_dois_jeitos(con, a, b):
    x, y = con.execute("SELECT chave_rua(?), chave_rua(?)", [a, b]).fetchone()
    assert x == y and x


def test_numero(con):
    assert con.execute("SELECT num('0123A'), num('S/N'), num('0'), num('KM 12')").fetchone() == (123, None, None, None)


def test_todos_os_municipios_tem_codigo_da_receita():
    m = json.loads((REF / "municipios.json").read_text())
    assert len(m) == 5571 and len({x["tom"] for x in m}) == 5571
    assert next(x for x in m if x["tom"] == 7107)["ibge"] == "3550308"


def test_categorias_usam_cnaes_que_existem():
    subs = json.loads((REF / "cnae.json").read_text())["subclasses"]
    for c in json.loads((REF / "categorias.json").read_text()):
        assert set(c["compradores"] + c["concorrentes"]) <= set(subs), c["id"]
        assert c["compradores"] or c["concorrentes"]


def test_speck_confere_com_o_vetor_publicado():
    # Speck64/128 do artigo original: chave 1b1a1918 13121110 0b0a0908 03020100, texto 3b726574 7475432d.
    ks = _chaves(bytes.fromhex("0001020308090a0b1011121318191a1b"))
    x, y, m = 0x3B726574, 0x7475432D, 0xFFFFFFFF
    for k in ks:
        x = ((((x >> 8) | (x << 24)) + y) & m) ^ k
        y = (((y << 3) | (y >> 29)) & m) ^ x
    assert (x, y) == (0x8C6FA548, 0x454E028B)


def test_etiqueta_estavel():
    e = etiquetas(np.array(["00000000000191", "12ABC34501DE35"], dtype="S14"), bytes(range(16)))
    assert [int(x) for x in e] == json.loads((Path(__file__).parent / "etiquetas.json").read_text())
