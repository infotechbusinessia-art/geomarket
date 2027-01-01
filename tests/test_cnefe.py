"""Testes do protótipo CNEFE com dados sintéticos, sem rede."""

import pandas as pd

from geomarket.enriquecimento import cnefe

CAB = ("COD_UNICO_ENDERECO;COD_UF;COD_MUNICIPIO;COD_DISTRITO;COD_SUBDISTRITO;COD_SETOR;NUM_QUADRA;NUM_FACE;CEP;"
       "DSC_LOCALIDADE;NOM_TIPO_SEGLOGR;NOM_TITULO_SEGLOGR;NOM_SEGLOGR;NUM_ENDERECO;DSC_MODIFICADOR;"
       "NOM_COMP_ELEM1;VAL_COMP_ELEM1;NOM_COMP_ELEM2;VAL_COMP_ELEM2;NOM_COMP_ELEM3;VAL_COMP_ELEM3;"
       "NOM_COMP_ELEM4;VAL_COMP_ELEM4;NOM_COMP_ELEM5;VAL_COMP_ELEM5;LATITUDE;LONGITUDE;NV_GEO_COORD;COD_ESPECIE")


def _linha(i, cep, tipo, titulo, nome, num, loc, lat, lon, nv=1):
    campos = [str(i), "12", "1200401", "120040105", "12004010500", "120040105000011P", "1", "1", cep, loc, tipo, titulo, nome,
              str(num), "", "", "", "", "", "", "", "", "", "", "", f"{lat}", f"{lon}", str(nv), "1"]
    return ";".join(campos)


def _cnefe_sintetico(tmp_path):
    linhas = [CAB]
    # Rua São João: números 10..200, CEP 69900010, bairro Centro
    for k, n in enumerate(range(10, 201, 10)):
        linhas.append(_linha(k, "69900010", "RUA", "", "SAO JOAO", n, "CENTRO", -9.9700 - k * 0.0001, -67.8100))
    # Avenida Brasil com título, CEP 69900020
    for k, n in enumerate([100, 120, 140]):
        linhas.append(_linha(100 + k, "69900020", "AVENIDA", "PRESIDENTE", "BRASIL", n, "BOSQUE", -9.9600, -67.8200 - k * 0.0001))
    # Travessa das Flores, CEP 69900030
    for k, n in enumerate([5, 15, 25]):
        linhas.append(_linha(200 + k, "69900030", "TRAVESSA", "", "DAS FLORES", n, "FLORES", -9.9500 - k * 0.0001, -67.8300))
    # ponto sem coordenada confiável (nível 6) deve ser ignorado
    linhas.append(_linha(300, "69900040", "RUA", "", "IGNORADA", 1, "X", -9.9, -67.8, nv=6))
    p = tmp_path / "cnefe.csv"
    p.write_text("\n".join(linhas) + "\n", encoding="utf-8")
    return p


def _empresas():
    return pd.DataFrame([
        # exato: abreviação, acento e tipo
        {"cnpj": "A", "municipio": 1200401, "cep": "69900-010", "logradouro": "R. São João", "numero": "50", "bairro": "Centro", "pn": False},
        # vizinho no mesmo CEP
        {"cnpj": "B", "municipio": 1200401, "cep": "69900010", "logradouro": "RUA SAO JOAO", "numero": "54", "bairro": "CENTRO", "pn": False},
        # sem número: centro da rua no CEP
        {"cnpj": "C", "municipio": 1200401, "cep": "69900010", "logradouro": "RUA SAO JOAO", "numero": "SN", "bairro": "CENTRO", "pn": False},
        # título abreviado
        {"cnpj": "D", "municipio": 1200401, "cep": "69900020", "logradouro": "AV PRES BRASIL", "numero": "120", "bairro": "BOSQUE", "pn": False},
        # grafia aproximada dentro do CEP
        {"cnpj": "E", "municipio": 1200401, "cep": "69900030", "logradouro": "TV DAS FLORS", "numero": "15", "bairro": "FLORES", "pn": False},
        # rua desconhecida, CEP conhecido
        {"cnpj": "F", "municipio": 1200401, "cep": "69900020", "logradouro": "RUA INEXISTENTE", "numero": "9", "bairro": "BOSQUE", "pn": False},
        # só bairro
        {"cnpj": "G", "municipio": 1200401, "cep": "69999999", "logradouro": "RUA INEXISTENTE", "numero": "9", "bairro": "FLORES", "pn": False},
        # nada
        {"cnpj": "H", "municipio": 1200401, "cep": "69999999", "logradouro": "RUA INEXISTENTE", "numero": "9", "bairro": "NADA", "pn": False},
        # 2135 com endereço completo: não pode passar de bairro
        {"cnpj": "I", "municipio": 1200401, "cep": "69900010", "logradouro": "RUA SAO JOAO", "numero": "50", "bairro": "CENTRO", "pn": True},
    ])


def _rodar(tmp_path, fuzzy=True):
    con = cnefe.conectar("1GB")
    cnefe.preparar_cnefe(con, _cnefe_sintetico(tmp_path))
    return cnefe.geocodificar(con, _empresas(), fuzzy=fuzzy).set_index("cnpj")


def test_cascata_de_niveis(tmp_path):
    r = _rodar(tmp_path)
    assert (r.loc["A", "nivel"], r.loc["A", "metodo"]) == (1, "exato")
    assert r.loc["B", "nivel"] == 2 and r.loc["B", "metodo"] == "vizinho_cep"
    assert r.loc["C", "nivel"] == 2 and r.loc["C", "metodo"] == "rua_cep"
    assert r.loc["D", "nivel"] == 1
    assert r.loc["E", "metodo"] == "aprox_cep" and r.loc["E", "nivel"] in (1, 2)
    assert r.loc["F", "nivel"] == 3 and r.loc["F", "metodo"] == "cep"
    assert r.loc["G", "nivel"] == 4 and r.loc["G", "metodo"] == "bairro"
    assert r.loc["H", "nivel"] == 5 and pd.isna(r.loc["H", "lat"])
    assert r.loc["A", "score"] > r.loc["B", "score"] > r.loc["F", "score"] > r.loc["G", "score"]


def test_sem_fuzzy_grafia_diferente_nao_vira_rua(tmp_path):
    r = _rodar(tmp_path, fuzzy=False)
    assert r.loc["E", "metodo"] != "aprox_cep"


def test_2135_nunca_melhor_que_bairro(tmp_path):
    r = _rodar(tmp_path)
    assert r.loc["I", "nivel"] >= 4
    assert r.loc["I", "metodo"] in ("bairro", "municipio")


def test_natureza_2135_tambem_pela_coluna_natureza(tmp_path):
    emp = _empresas().iloc[[0]].assign(pn=False, natureza="2135")
    con = cnefe.conectar("1GB")
    cnefe.preparar_cnefe(con, _cnefe_sintetico(tmp_path))
    r = cnefe.geocodificar(con, emp)
    assert r.loc[0, "nivel"] >= 4


def test_combinar_mantem_o_melhor_nivel():
    atual = pd.DataFrame({"cnpj": ["A", "B", "C"], "nivel": [1, 4, 3], "lat": [1.0, None, 3.0], "lon": [1.0, None, 3.0]})
    novo = pd.DataFrame({"cnpj": ["A", "B", "C"], "nivel": [2, 2, 3], "lat": [9.0, 9.0, 9.0], "lon": [9.0, 9.0, 9.0],
                         "metodo": ["rua_cep", "vizinho_cep", "cep"], "score": [0.6, 0.8, 0.4]})
    c = cnefe.combinar(atual, novo).set_index("cnpj")
    assert c.loc["A", "nivel_final"] == 1 and c.loc["A", "fonte_final"] == "atual"
    assert c.loc["B", "nivel_final"] == 2 and c.loc["B", "fonte_final"] == "cnefe"
    assert c.loc["C", "nivel_final"] == 3 and c.loc["C", "fonte_final"] == "atual"


def test_ponto_de_baixa_qualidade_ignorado(tmp_path):
    con = cnefe.conectar("1GB")
    n = cnefe.preparar_cnefe(con, _cnefe_sintetico(tmp_path))
    assert n == 20 + 3 + 3
