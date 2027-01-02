"""Testes do framework próprio de coleta contínua e educada (coletor.py)."""

from pathlib import Path
import pandas as pd

from geomarket.enriquecimento import coletor, rede


def test_fila_dominios_respeita_intervalo_e_bloqueio():
    tempo = [0.0]
    pausas: list[float] = []

    def relogio() -> float:
        return tempo[0]

    def dormir(s: float) -> None:
        pausas.append(s)
        tempo[0] += s

    fila = coletor.FilaDominios(intervalo_s=2.0, relogio=relogio)
    fila.enfileirar(coletor.ItemFila("1", "https://a.com.br/", "a.com.br"))
    fila.enfileirar(coletor.ItemFila("2", "https://a.com.br/contato", "a.com.br"))
    fila.enfileirar(coletor.ItemFila("3", "https://b.com.br/", "b.com.br"))

    # Rodízio: a.com.br e b.com.br saem sem espera
    i1 = fila.proximo(dormir=dormir)
    i2 = fila.proximo(dormir=dormir)
    assert i1 is not None and i1.dominio == "a.com.br"
    assert i2 is not None and i2.dominio == "b.com.br"
    assert pausas == []

    # Segunda chamada para a.com.br exige espera de 2.0 s
    i3 = fila.proximo(dormir=dormir)
    assert i3 is not None and i3.url == "https://a.com.br/contato"
    assert len(pausas) == 1 and pausas[0] >= 1.9

    # Bloqueio descarta itens restantes do domínio
    fila.enfileirar(coletor.ItemFila("4", "https://c.com.br/1", "c.com.br"))
    fila.bloquear_dominio("c.com.br", cooldown_s=60.0)
    assert fila.proximo(dormir=dormir) is None


def test_politica_bloqueia_google_e_instagram():
    cliente = coletor.ClientePolido(checar_ssrf=False)
    ok_g, mot_g, _ = cliente.pode_buscar("https://www.google.com/maps/place/foo")
    assert not ok_g and mot_g == "politica:proibido"

    ok_ig, mot_ig, _ = cliente.pode_buscar("https://www.instagram.com/restaurante/")
    assert not ok_ig and mot_ig == "politica:so_link"


def test_extrair_sinais_html_sem_guardar_html_e_sem_cpf():
    html = """
    <html><head>
      <script type="application/ld+json">
        {"@type": "Restaurant", "aggregateRating": {"ratingValue": "4.7", "reviewCount": 128},
         "openingHours": "Seg-Sex 11:00-22:00", "hasMenu": "https://restaurante.com.br/cardapio.pdf"}
      </script>
    </head><body>
      <a href="https://wa.me/5568999990000">WhatsApp</a>
      <a href="https://instagram.com/saboracre">Instagram</a>
      <a href="https://www.ifood.com.br/delivery/rio-branco/sabor">iFood</a>
      <footer>Copyright 2026 Sabor Acre - CPF 123.456.789-00</footer>
    </body></html>
    """
    s = coletor.extrair_sinais_html(html, "https://restaurante.com.br/")
    assert s["nota"] == 4.7
    assert s["avaliacoes"] == 128
    assert s["whatsapp"] == "https://wa.me/5568999990000"
    assert s["instagram"] == "https://instagram.com/saboracre"
    assert s["cardapio_url"] == "https://restaurante.com.br/cardapio.pdf"
    assert s["horario"] == "Seg-Sex 11:00-22:00"
    assert s["sinal_atividade"] == "site_ativo_2026"
    assert "html" not in s
    assert "123.456.789-00" not in coletor.remover_dados_pessoais(html)


def test_cruzar_osm_pois_pula_2135_e_mei(tmp_path: Path):
    pois = pd.DataFrame([
        {
            "osm_id": 101, "osm_tipo": "node", "categoria": "amenity:restaurant",
            "nome": "Restaurante Sabor do Norte", "nome_norm": "RESTAURANTE SABOR DO NORTE",
            "lat": -9.9740, "lon": -67.8100, "logradouro_norm": "BRASIL", "numero": 100,
            "cep": "69900001", "municipio_norm": "RIO BRANCO",
            "website": "https://sabordnorte.com.br", "phone": "+55 68 3224-0000",
            "opening_hours": "Mo-Sa 11:00-22:00", "cuisine": "regional",
            "instagram": "@sabordnorte", "delivery": "yes", "takeaway": "yes", "fechado_osm": False,
        }
    ])
    p_pois = tmp_path / "pois.parquet"
    pois.to_parquet(p_pois, index=False)

    empresas = pd.DataFrame([
        {"cnpj": "11111111000101", "pn": False, "porte": "ME", "fantasia": "Restaurante Sabor do Norte", "razao": "SABOR DO NORTE LTDA", "lat": -9.9742, "lon": -67.8101},
        {"cnpj": "22222222000102", "pn": True, "porte": "ME", "fantasia": "Restaurante Sabor do Norte", "razao": "JOAO SILVA", "lat": -9.9740, "lon": -67.8100},
        {"cnpj": "33333333000103", "pn": False, "porte": "MEI", "mei": True, "fantasia": "Restaurante Sabor do Norte", "razao": "MARIA MEI", "lat": -9.9740, "lon": -67.8100},
    ])
    hits = coletor.cruzar_osm_pois(empresas, p_pois)
    assert len(hits) == 1
    assert hits.iloc[0]["cnpj"] == "11111111000101"
    assert hits.iloc[0]["website"] == "https://sabordnorte.com.br"
    assert hits.iloc[0]["opening_hours"] == "Mo-Sa 11:00-22:00"
    assert hits.iloc[0]["sinal_atividade"] == "osm_poi"


def test_dominio_de_email_filtra_genericos():
    assert coletor.dominio_de_email("contato@padariax.com.br") == "padariax.com.br"
    assert coletor.dominio_de_email("dono@gmail.com") is None
    assert coletor.dominio_de_email("dono@aol.com") is None
    assert coletor.dominio_de_email("") is None
