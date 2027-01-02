"""Condições do revisor para integrar o CNEFE: 2135 no máximo bairro, grafia aproximada e plano de diff para o D1."""

import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

from geomarket import geo, importar_geo_diff as imp
from test_geo_cnefe import _preparar, _rua_sao_joao  # noqa: E402

BRT = ZoneInfo("America/Sao_Paulo")
NOITE = datetime(2027, 1, 1, 21, 30, tzinfo=BRT)
TARDE = datetime(2027, 1, 1, 15, 0, tzinfo=BRT)


def test_2135_nunca_sai_com_nivel_1_a_3(tmp_path):
    empresas = [
        ("P1", "RUA SAO JOAO", "50", "69900010", "CENTRO", "pn"),  # exato
        ("P2", "RUA SAO JOAO", "54", "69900010", "CENTRO", "pn"),  # vizinho
        ("P3", "RUA SAO JOAO", "SN", "69900010", "CENTRO", "pn"),  # centro da rua
        ("P4", "RUA INEXISTENTE", "9", "69900020", "BOSQUE", "pn"),  # CEP
        ("P5", "TV DAS FLORS", "15", "69900030", "FLORES", "pn"),  # grafia aproximada
        ("A", "RUA SAO JOAO", "50", "69900010", "CENTRO", "pj"),
    ]
    r = _preparar(tmp_path, empresas, _rua_sao_joao())
    pn = r.loc[["P1", "P2", "P3", "P4", "P5"]]
    assert (pn["nivel"] >= 4).all(), pn["nivel"].to_dict()
    assert r.loc["A", "nivel"] == 1


def test_trava_do_pipeline_apaga_resultado_ruim(tmp_path):
    empresas = [("P", "RUA SAO JOAO", "50", "69900010", "CENTRO", "pn")]
    _preparar(tmp_path, empresas, _rua_sao_joao())
    from geomarket import receita

    con = receita.conectar("1GB")
    ruim = pd.DataFrame({"cnpj": ["P"], "nivel": [2]})
    ruim.to_parquet(tmp_path / "ruim.parquet")
    with pytest.raises(RuntimeError):
        geo.conferir_pessoa_natural(con, str(tmp_path / "classificados.parquet"), tmp_path / "ruim.parquet")
    assert not (tmp_path / "ruim.parquet").exists()


def test_grafia_aproximada_nunca_vira_nivel_1(tmp_path):
    # "TV DAS FLORS" x "DAS FLORES", número 15 igual ao do CNEFE: antes virava nível 1.
    empresas = [("E", "TV DAS FLORS", "15", "69900030", "FLORES", "pj")]
    r = _preparar(tmp_path, empresas, _rua_sao_joao())
    assert r.loc["E", "nivel"] == 2


def test_grafia_aproximada_fica_com_a_rua_mais_parecida_sem_empate(tmp_path):
    pontos = _rua_sao_joao()
    # Ambas passam do limite; a melhor tem vantagem de pelo menos 0,02 sobre a segunda.
    pontos += [(69900040, "BENJAMIN CONSTANTE", n, "X", -9.9000, -67.8000) for n in (5, 15, 25)]
    pontos += [(69900040, "BENJAMIN COSTANT", n, "X", -9.8000, -67.7000) for n in (5, 15, 25)]
    empresas = [("T", "BENJAMIN CONSTANT", "7", "69900040", "X", "pj")]
    r = _preparar(tmp_path, empresas, pontos)
    assert r.loc["T", "nivel"] == 2
    assert abs(r.loc["T", "lat"] - (-9.9000)) < 0.01


def test_grafia_aproximada_so_dentro_do_mesmo_cep(tmp_path):
    empresas = [("E", "TV DAS FLORS", "15", "69900031", "OUTRO", "pj")]
    r = _preparar(tmp_path, empresas, _rua_sao_joao())
    assert r.loc["E", "nivel"] >= 3


def test_grafia_aproximada_empate_entre_duas_ruas_nao_casa(tmp_path):
    pontos = _rua_sao_joao()
    # Duas ruas no mesmo CEP igualmente parecidas com "MARIO COVAS FILHO JUNIOR" (0,983 cada).
    pontos += [(69900040, "MARIO COVAS FILHO JUNIOX", n, "X", -9.9000, -67.8000) for n in (5, 15, 25)]
    pontos += [(69900040, "MARIO COVAS FILHO JUNIOZ", n, "X", -9.8000, -67.7000) for n in (5, 15, 25)]
    pontos += [(69900040, "OUTRA COISA", 1, "X", -9.8500, -67.7500)]
    empresas = [("T", "MARIO COVAS FILHO JUNIOR", "15", "69900040", "X", "pj")]
    r = _preparar(tmp_path, empresas, pontos)
    assert r.loc["T", "nivel"] >= 3


def _geo(linhas):
    return pd.DataFrame(linhas, columns=["cnpj", "nivel", "lat", "lon"])


def test_diff_so_nivel_ou_coordenada_alterados():
    antes = _geo([("1", 3, -9.9, -67.8), ("2", 3, -9.9, -67.8), ("3", 4, None, None), ("4", 2, -9.9, -67.8)])
    depois = _geo([("1", 3, -9.9, -67.8), ("2", 2, -9.9, -67.8), ("3", 2, -9.91, -67.81), ("4", 2, -9.95, -67.8), ("5", 5, None, None)])
    d = imp.diff_geo(antes, depois)
    assert sorted(d["cnpj"]) == ["2", "3", "4"]


def test_recusa_antes_das_21h_e_aceita_depois(tmp_path):
    antes = _geo([("1" * 14, 3, -9.9, -67.8)])
    depois = _geo([("1" * 14, 2, -9.9, -67.8)])
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes, depois, "AC", tmp_path / "p", agora=TARDE)
    assert not (tmp_path / "p").exists()
    r = imp.planejar(antes, depois, "AC", tmp_path / "p", agora=NOITE)
    assert r["nesta_execucao"] == 1
    sql = "".join(p.read_text() for p in (tmp_path / "p").glob("*.sql"))
    assert "INSERT INTO admin_auditoria" in sql and '"linhas": 1' in sql


def test_limite_de_10_mil_por_execucao_e_teto_de_60_por_cento():
    with pytest.raises(imp.ImportacaoRecusada):
        imp.conferir_execucao("AC", 10_001, 20_000, agora=NOITE)
    imp.conferir_execucao("AC", 10_000, 20_000, agora=NOITE)
    with pytest.raises(imp.ImportacaoRecusada):
        imp.conferir_execucao("AC", 5_000, 20_000, agora=NOITE, escritas_hoje=56_000)


def test_sp_nunca_inteiro_numa_execucao(tmp_path):
    n = 30_000
    antes = _geo([(str(i).zfill(14), 3, -23.5, -46.6) for i in range(n)])
    depois = _geo([(str(i).zfill(14), 2, -23.5, -46.6) for i in range(n)])
    # SP só entra com amostra própria aprovada; a do AC não vale para SP.
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes, depois, "SP", tmp_path / "sp0", agora=NOITE)
    v = json.loads(imp.VALIDACAO.read_text(encoding="utf-8"))
    v["ufs"]["SP"] = {**v["ufs"]["AC"], "uf": "SP"}
    val = tmp_path / "validacao-sp.json"
    val.write_text(json.dumps(v), encoding="utf-8")
    r = imp.planejar(antes, depois, "SP", tmp_path / "sp", agora=NOITE, max_linhas=10**9, validacao=val)
    assert r["nesta_execucao"] == 10_000 and r["restam"] == 20_000
    antes = antes.head(100)
    depois = depois.head(100)
    r = imp.planejar(antes, depois, "SP", tmp_path / "sp2", agora=NOITE, validacao=val)
    assert r["nesta_execucao"] == 50
    with pytest.raises(imp.ImportacaoRecusada):
        imp.conferir_execucao("SP", 100, 100, agora=NOITE)


def test_diff_com_2135_em_nivel_1_a_3_e_recusado(tmp_path):
    antes = pd.DataFrame({"cnpj": ["1" * 14], "nivel": [4], "lat": [-9.9], "lon": [-67.8], "pn": [True]})
    depois = pd.DataFrame({"cnpj": ["1" * 14], "nivel": [2], "lat": [-9.9], "lon": [-67.8], "pn": [True]})
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes, depois, "AC", tmp_path / "x", agora=NOITE)
