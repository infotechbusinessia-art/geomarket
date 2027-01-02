import pandas as pd

from geomarket.enriquecimento import coletor_piloto as cp
from geomarket.enriquecimento import geo_offline_executar as go


def test_dominio_proprio_exclui_gratuitos():
    assert cp.dominio_proprio("a@gmail.com") is None
    assert cp.dominio_proprio("a@hotmail.com.br") is None
    assert cp.dominio_proprio("a@bol.com.br") is None
    assert cp.dominio_proprio("contato@padariax.com.br") == "padariax.com.br"
    assert cp.dominio_proprio("contato@padariax.com.br", "gratuito") is None


def test_elegiveis_pula_2135_e_mei():
    df = pd.DataFrame({
        "cnpj": ["1", "2", "3", "4"],
        "pn": [False, True, False, False],
        "porte": ["01", "01", "MEI", "03"],
        "email": ["c@loja1.com.br", "c@loja2.com.br", "c@loja3.com.br", "c@gmail.com"],
        "email_tipo": ["proprio", "proprio", "proprio", "gratuito"],
    })
    e = cp.elegiveis(df)
    assert list(e.cnpj) == ["1"]


def test_email_e_telefone_corporativos():
    assert cp.email_corporativo("contato", "loja.com.br", "loja.com.br") == "contato@loja.com.br"
    assert cp.email_corporativo("joao.silva", "loja.com.br", "loja.com.br") is None
    assert cp.email_corporativo("contato", "outra.com.br", "loja.com.br") is None
    assert cp.telefone_normalizado("+55 (68) 3213-5010") == "6832135010"
    assert cp.telefone_normalizado("123") is None


def test_links_internos_nao_saem_do_dominio():
    html = '<a href="/contato">c</a><a href="https://instagram.com/x/contato">i</a><a href="https://outra.com.br/contato">o</a>'
    assert cp.links_internos(html, "https://loja.com.br/", "loja.com.br") == ["https://loja.com.br/contato"]


def test_revisita_30_dias_e_shard():
    eleg = pd.DataFrame({"cnpj": [str(i) for i in range(40)], "dominio": [f"d{i}.com.br" for i in range(40)], "score": [1] * 40})
    agora = 1_800_000_000
    vis = {"d0.com.br": agora - 5 * 86400, "d1.com.br": agora - 40 * 86400}
    s = cp.selecionar_dominios(eleg, vis, limite=100, agora=agora)
    assert "d0.com.br" not in set(s.dominio)
    assert "d1.com.br" in set(s.dominio)
    a = cp.selecionar_dominios(eleg, {}, limite=100, shard=0, shards=2, agora=agora)
    b = cp.selecionar_dominios(eleg, {}, limite=100, shard=1, shards=2, agora=agora)
    assert not set(a.cnpj) & set(b.cnpj) and len(a) + len(b) == 40


def test_concorrencia_tem_teto():
    assert cp.CONCORRENCIA_TETO == 200
    assert cp.MAX_PAGINAS_DOMINIO == 3
    assert "github.com/infotechbusinessia-art/geomarket" in cp.UA_PROJETO


def test_validacao_osm_por_uf():
    assert go.uf_aprovada("AC") is not None
    assert go.uf_aprovada("SP") is None


def test_melhorias_so_osm_endereco_e_nunca_2135():
    base = pd.DataFrame({"cnpj": ["1", "2", "3"], "pn": [False, True, False], "nivel": [4, 4, 1], "lat": [None] * 3, "lon": [None] * 3})
    geo = pd.DataFrame({"cnpj": ["1", "2", "3"], "lat": [-9.0] * 3, "lon": [-67.0] * 3, "nivel": [1, 1, 1],
                        "precisao": ["rooftop"] * 3, "fonte": ["osm_endereco", "osm_endereco", "osm_rua"]})
    m = go.melhorias(base, geo, ["osm_endereco"])
    assert list(m.cnpj) == ["1"]
