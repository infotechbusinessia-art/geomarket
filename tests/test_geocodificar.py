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
        enriquecidos_cnpjs={"00000000000434": 1},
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


def test_cache_negativo_nunca_reconsulta_mesmo_apos_um_ano():
    fila = pd.DataFrame([
        {"cnpj": "11111111000101", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua Inexistente", "numero": "999", "cep": "69900000", "municipio_nome": "Rio Branco"},
    ])
    chave = g.chave_endereco("Rua Inexistente", "999", "69900000", "Rio Branco", "AC")
    cache_antigo = pd.DataFrame([
        {"chave": chave, "lat": None, "lon": None, "nivel": 0, "precisao": "nao_localizado", "osm_tipo": "", "achou": False, "consultado_em": 1700000000},
    ])
    chamadas = 0

    def fake_query(params, pediu_num):
        nonlocal chamadas
        chamadas += 1
        return (None, None)

    _, _, resumo = g.geocodificar_lote(
        fila, cache_antigo, consultar=fake_query, intervalo_s=0, agora_ts=1700000000 + 400 * 86400
    )
    assert chamadas == 0
    assert resumo["acertos_cache"] == 1
    assert resumo["consultas_http"] == 0


def test_429_e_403_param_dia_inteiro_com_parado_ate():
    fila = pd.DataFrame([
        {"cnpj": "11111111000101", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua A", "numero": "1", "cep": "69900000", "municipio_nome": "Rio Branco"},
        {"cnpj": "22222222000102", "uf": "AC", "pn": False, "nivel": 3, "logradouro": "Rua B", "numero": "2", "cep": "69900001", "municipio_nome": "Rio Branco"},
    ])
    for codigo in ("429", "403"):
        estado = g.estado_vazio("2026-12-31")
        chamadas = 0

        def fake_query(params, pediu_num):
            nonlocal chamadas
            chamadas += 1
            return (None, f"rate_limit:{codigo}")

        # 2026-12-31T12:00:00Z = 1798718400
        _, _, r1 = g.geocodificar_lote(fila, consultar=fake_query, intervalo_s=0, agora_ts=1798718400, estado=estado)
        assert chamadas == 1
        assert r1["erro_429"] == 1
        assert estado["parado_ate"] == "2026-12-31"

        # Segunda tentativa no mesmo dia: zero consultas HTTP
        _, _, r2 = g.geocodificar_lote(fila, consultar=fake_query, intervalo_s=0, agora_ts=1798722000, estado=estado)
        assert chamadas == 1
        assert r2["consultas_http"] == 0
        assert r2["parou_por"] == "parado_ate:2026-12-31"


def test_teto_diario_limita_consultas():
    fila = pd.DataFrame([
        {"cnpj": f"{i:014d}", "uf": "AC", "pn": False, "nivel": 3, "logradouro": f"Rua {i}", "numero": str(i), "cep": "69900000", "municipio_nome": "Rio Branco"}
        for i in range(1, 6)
    ])
    estado = {"dia": "2026-12-31", "consultas": 998, "parado_ate": None}
    chamadas = 0

    def fake_query(params, pediu_num):
        nonlocal chamadas
        chamadas += 1
        return ({"lat": -9.97, "lon": -67.81, "nivel": 1, "precisao": "rooftop", "osm_tipo": "house"}, None)

    _, _, resumo = g.geocodificar_lote(
        fila, consultar=fake_query, intervalo_s=0, agora_ts=1798718400, estado=estado, teto_diario=1000
    )
    assert chamadas == 2
    assert estado["consultas"] == 1000
    assert resumo["parou_por"] == "teto_diario"


def test_lgpd_natureza_2135_nunca_envia_rua_e_limita_a_bairro():
    row_ei = {
        "cnpj": "99999999000199",
        "uf": "SP",
        "pn": True,
        "natureza": "2135",
        "nivel": 5,
        "logradouro": "Rua Residencial Privada",
        "numero": "42",
        "bairro": "Pirituba",
        "cep": "05172185",
        "municipio_nome": "São Paulo",
    }
    params = g.montar_query_nominatim(row_ei)
    assert params is not None
    assert "street" not in params
    assert "42" not in str(params)
    assert "RESIDENCIAL" not in str(params).upper()
    assert params["postalcode"] == "05172-185"

    # Mesmo se o Nominatim devolver nível 1 (rooftop), o robô limita a bairro (nível 4)
    fila = pd.DataFrame([row_ei])

    def fake_query(p, pediu_num):
        assert "street" not in p
        assert pediu_num is False
        return ({"lat": -23.48, "lon": -46.72, "nivel": 1, "precisao": "rooftop", "osm_tipo": "house"}, None)

    novos, _, resumo = g.geocodificar_lote(fila, consultar=fake_query, intervalo_s=0, agora_ts=1798718400)
    assert len(novos) == 1
    assert int(novos.iloc[0]["nivel"]) == 4
    assert novos.iloc[0]["precisao"] == "bairro"
    assert bool(novos.iloc[0]["pn"]) is True
    # Resumo só contém contadores, nunca endereço/CNPJ/coordenadas
    txt = str(resumo)
    assert "99999999000199" not in txt
    assert "RESIDENCIAL" not in txt.upper()
    assert "-23.48" not in txt


def test_mesclar_geo_empate_fica_com_o_ponto_atual():
    from geomarket.enriquecimento import geocodificar as g

    antigo = pd.DataFrame([
        {"cnpj": "A", "uf": "AC", "lat": -9.1, "lon": -67.1, "nivel": 2, "precisao": "rua", "fonte": "nominatim", "atualizado_em": 10},
        {"cnpj": "B", "uf": "AC", "lat": -9.2, "lon": -67.2, "nivel": 3, "precisao": "cep", "fonte": "nominatim", "atualizado_em": 10},
        {"cnpj": "C", "uf": "AC", "lat": -9.3, "lon": -67.3, "nivel": 2, "precisao": "rua", "fonte": "nominatim", "atualizado_em": 10},
    ])
    novo = pd.DataFrame([
        {"cnpj": "A", "uf": "AC", "lat": -8.1, "lon": -66.1, "nivel": 2, "precisao": "rua", "fonte": "nominatim", "atualizado_em": 99},
        {"cnpj": "B", "uf": "AC", "lat": -8.2, "lon": -66.2, "nivel": 1, "precisao": "rooftop", "fonte": "nominatim", "atualizado_em": 99},
        {"cnpj": "C", "uf": "AC", "lat": -8.3, "lon": -66.3, "nivel": 3, "precisao": "cep", "fonte": "nominatim", "atualizado_em": 99},
    ])
    m = g.mesclar_geo(antigo, novo).set_index("cnpj")
    assert m.loc["A", "lat"] == -9.1  # empate: fica o atual
    assert m.loc["B", "lat"] == -8.2 and m.loc["B", "nivel"] == 1  # novo melhor
    assert m.loc["C", "lat"] == -9.3 and m.loc["C", "nivel"] == 2  # novo pior não sobrescreve


def test_fila_pega_so_niveis_3_a_5():
    from geomarket.enriquecimento import geocodificar as g

    df = pd.DataFrame([
        {"cnpj": "00000000000191", "uf": "AC", "pn": False, "nivel": 1, "score": 1},
        {"cnpj": "00000000000272", "uf": "AC", "pn": False, "nivel": 2, "score": 1},
        {"cnpj": "00000000000353", "uf": "AC", "pn": False, "nivel": 3, "score": 1},
        {"cnpj": "00000000000434", "uf": "AC", "pn": False, "nivel": 5, "score": 1},
    ])
    assert list(g.selecionar_fila(df, limite=10)["cnpj"]) == ["00000000000353", "00000000000434"]
