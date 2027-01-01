from geomarket.enriquecimento.cardapio import extrair_sinais_digitais
from geomarket.enriquecimento.d_reputacao import extrair_nota_tavily


def test_extrair_nota_tavily_identifica_fonte_e_padroes_ptbr():
    r1 = extrair_nota_tavily(
        "Pizzaria Bella Massa - ★ 4,7 (312 avaliações) em São Paulo",
        "Pizzaria Bella Massa",
        "https://www.google.com/maps/place/Pizzaria+Bella+Massa",
    )
    assert r1 is not None
    assert r1["nota"] == 4.7
    assert r1["avaliacoes"] == 312
    assert r1["fonte"] == "google_maps"

    r2 = extrair_nota_tavily(
        "Hamburgueria Brasa: avaliação 4,5 de 5 com 1.240 opiniões",
        "Hamburgueria Brasa",
        "https://www.tripadvisor.com.br/Restaurant_Review-Brasa",
    )
    assert r2 is not None
    assert r2["nota"] == 4.5
    assert r2["avaliacoes"] == 1240
    assert r2["fonte"] == "tripadvisor"


def test_extrair_sinais_digitais_detecta_whatsapp_delivery_e_stack():
    html = '''
    <html><head>
      <script src="https://www.googletagmanager.com/gtag/js?id=G-123"></script>
      <link rel="stylesheet" href="/wp-content/themes/loja/style.css">
    </head><body>
      <a href="https://wa.me/5511999999999">Fale no WhatsApp</a>
      <a href="https://www.ifood.com.br/delivery/sp/bella-massa">Peça no iFood</a>
    </body></html>
    '''
    links = [
        ("https://wa.me/5511999999999", "Fale no WhatsApp"),
        ("https://www.ifood.com.br/delivery/sp/bella-massa", "Peça no iFood"),
    ]
    s = extrair_sinais_digitais(html, links)
    assert s["whatsapp"] is True
    assert "ifood" in s["delivery"]
    assert "wordpress" in s["tech"]
    assert "google_analytics" in s["tech"]
