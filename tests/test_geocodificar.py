import pandas as pd

from geomarket.enriquecimento import geocodificar as g


def test_chave_endereco_normaliza_acento_e_cep():
    k1 = g.chave_endereco("Rua São João", "120", "05172-185", "São Paulo", "sp")
    k2 = g.chave_endereco("RUA SAO JOAO", "120", "05172185", "SAO PAULO", "SP")
    assert k1 == k2
    assert len(k1) == 20


def test_classificar_precisao_niveis():
    assert g.classificar_precisao({"addresstype": "house", "address": {"house_number": "10"}}, True) == (1, "rooftop")
    assert g.classificar_precisao({"addresstype": "road", "class": "highway", "address": {}}, True) == (2, "rua")
    assert g.classificar_precisao({"addresstype": "postcode", "address": {}}, True) == (3, "cep")
    assert g.classificar_precisao({"addresstype": "suburb", "address": {}}, True) == (4, "bairro")
    assert g.classificar_precisao({"addresstype": "city", "address": {}}, True) == (5, "municipio")


def test_selecionar_fila_respeita_prioridade_e_exclui_2135():
    df = pd.DataFrame([
        {"cnpj": "00000000000191", "uf": "AC", "pn": True, "nivel": 4, "score": 95},   # 2135 -> fora
        {"cnpj": "00000000000272", "uf": "AC", "pn": False, "nivel": 1, "score": 90},  # já exato -> fora
        {"cnpj": "00000000000353", "uf": "AC", "pn": False, "nivel": 3, "score": 50},  # comum
        {"cnpj": "00000000000434", "uf": "AC", "pn": False, "nivel": 4, "score": 40},  # enriquecida
        {"cnpj": "00000000000515", "uf": "AC", "pn": False, "nivel": 3, "score": 30},  # comprada/prioridade
    ])
    fila = g.selecionar_fila(
        df,
        prioridade_cnpjs={"00000000000515"},
        enriquecidos_cnpjs={"00000000000434"},
        limite=10,
    )
    assert list(fila["cnpj"]) == ["00000000000515", "00000000000434", "00000000000353"]


def test_geocodificar_lote_usa_cache_e_respeita_intervalo():
    fila = pd.DataFrame([
        {"cnpj": "11111111000101", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Av Brasil", "numero": "100", "cep": "69900000", "municipio_nome": "Rio Branco"},
        {"cnpj": "22222222000102", "uf": "AC", "pn": False, "nivel": 4, "logradouro": "Av Brasil", "numero": "100", "cep": "69900000", "municipio_nome": "Rio Branco"},
        {"cnpj": "33333333000103", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua Ceará", "numero": "50", "cep": "69900100", "municipio_nome": "Rio Branco"},
    ])
    chamadas = []
    dormidas = []
    t = [100.0]

    def fake_clock():
        return t[0]

    def fake_sleep(s):
        dormidas.append(s)
        t[0] += s

    def fake_query(params, pediu_num):
        chamadas.append(params["street"])
        t[0] += 0.1
        return ({"lat": -9.9747, "lon": -67.81, "nivel": 1, "precisao": "rooftop", "osm_tipo": "house"}, None)

    novos, cache, resumo = g.geocodificar_lote(
        fila, consultar=fake_query, intervalo_s=1.1, dormir=fake_sleep, relogio=fake_clock, agora_ts=1700000000
    )
    # 2º CNPJ tem o mesmo endereço do 1º -> usa cache sem fazer nova chamada HTTP!
    assert len(chamadas) == 2
    assert resumo["consultas_http"] == 2
    assert resumo["acertos_cache"] == 1
    assert resumo["melhorados"] == 3
    assert len(novos) == 3
    assert len(cache) == 2
    assert len(dormidas) == 1 and dormidas[0] >= 0.99


def test_geocodificar_lote_para_em_rate_limit():
    fila = pd.DataFrame([
        {"cnpj": "11111111000101", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua A", "numero": "1", "cep": "69900000", "municipio_nome": "Rio Branco"},
        {"cnpj": "22222222000102", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua B", "numero": "2", "cep": "69900001", "municipio_nome": "Rio Branco"},
    ])
    chamadas = 0

    def fake_query(params, pediu_num):
        nonlocal chamadas
        chamadas += 1
        return (None, "rate_limit:429")

    novos, _, resumo = g.geocodificar_lote(fila, consultar=fake_query, intervalo_s=0)
    assert chamadas == 1
    assert resumo["parou_por"] == "rate_limit:429"
    assert novos.empty
