import json

import numpy as np
import pandas as pd
import pytest

from geomarket import fontes, pof, setores


def test_classes_de_renda_somam_um_e_sobem_com_a_renda():
    c = setores._classes(np.log(np.array([1500.0, 6000.0, 30000.0])), np.array([0.7, 0.7, 0.7]))
    assert c.shape == (3, len(pof.CLASSES))
    assert np.allclose(c.sum(axis=1), 1)
    media = c @ np.arange(c.shape[1])
    assert media[0] < media[1] < media[2]


def test_familias_dos_setores_fecham_com_a_pesquisa_da_uf():
    n = 40
    s = pd.DataFrame({
        "setor": [str(i) for i in range(n)], "uf": "SP", "mun": 1, "urbano": True, "area": "a", "nome_area": "a", "ap": [f"ap{i % 4}" for i in range(n)],
        "dom": 100.0, "pop": 300.0, "media": np.linspace(1500, 12000, n), "mediana": np.linspace(1200, 9000, n), "pc_ap": np.repeat(1.0, n) * 1800, "pop2026": 12600.0,
    })  # fmt: skip
    alvo = [300, 200, 250, 120, 70, 40, 20]
    coef = {"ufs": {uf: {"familias": alvo} for uf in fontes.UFS}}
    fontes_ufs = fontes.UFS
    try:
        fontes.UFS = {"SP": "35"}
        out, ajuste = setores.estimar(s, coef)
    finally:
        fontes.UFS = fontes_ufs
    f = out[[f"f{k}" for k in range(7)]].sum().to_numpy()
    assert np.allclose(f / f.sum(), np.array(alvo) / sum(alvo), atol=1e-4)
    assert out["pop"].sum() == pytest.approx(12600)  # população de 2026, não a do Censo
    assert ajuste["SP"]["maior_diferenca_depois"] < 1e-4


def test_erro_vem_dos_pesos_de_replicacao():
    m = np.array([[10.0], [20.0], [30.0]])
    peso = np.array([1.0, 1.0, 2.0])
    iguais = np.repeat(peso[:, None], 5, axis=1)
    media, erro = pof._media_e_erro(m, peso, iguais)
    assert media[0] == 22.5 and erro[0] == pytest.approx(0)
    iguais[0, 0] = 9
    assert pof._media_e_erro(m, peso, iguais)[1][0] > 0


def test_correcao_de_precos_so_busca_quando_o_mes_muda(tmp_path, monkeypatch):
    arq = tmp_path / "pof.json"
    arq.write_text(json.dumps({"ipca": [1.0], "corrigido_ate": "2026-10"}))
    chamadas = []
    monkeypatch.setattr(pof, "ipca", lambda c, ate: (chamadas.append(ate), ([1.05], ate))[1])
    assert pof.corrigir(arq, [], "2026-11") == "2026-11"
    assert pof.corrigir(arq, [], "2026-11") == "2026-11"
    assert chamadas == ["2026-11"] and json.loads(arq.read_text())["ipca"] == [1.05]


def test_ipca_pondera_pelos_itens_da_categoria(monkeypatch):
    class R:
        def __init__(self, d):
            self.d = d

        def json(self):
            return self.d

    def get(url, **_):
        if url.endswith("metadados"):
            return R({"classificacoes": [{"categorias": [{"id": 1, "nome": "11.Carne"}, {"id": 2, "nome": "12.Leite"}]}]})
        serie = lambda a, b: {"202506": a, "202507": b}  # noqa: E731
        res = lambda i, s: {"classificacoes": [{"categoria": {str(i): ""}}], "series": [{"serie": s}]}  # noqa: E731
        return R([
            {"id": "63", "resultados": [res(1, serie("10", "0")), res(2, serie("0", "0"))]},
            {"id": "66", "resultados": [res(1, serie("3", "3")), res(2, serie("1", "1"))]},
        ])  # fmt: skip

    monkeypatch.setattr("requests.get", get)
    assert pof.ipca([{"ipca": "11 12"}, {"ipca": "12"}], "2025-07") == ([1.075, 1.0], "2025-07")
