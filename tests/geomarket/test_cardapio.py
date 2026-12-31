"""Cardápio e produtos sem IA, política de fontes e sites hostis. Nenhuma chamada real de rede."""

from __future__ import annotations

import json
import time

import pandas as pd
import pytest

from geomarket.enriquecimento import c_ia, cardapio, d_reputacao, deposito, esquema, estado, ia, orquestra, pagina, pdf_texto, rede

BASE = "https://www.sol.com.br/"


class Resp:
    def __init__(self, corpo=b"", status=200, tipo="text/html; charset=utf-8", **h):
        self.corpo, self.status_code, self.headers = corpo if isinstance(corpo, bytes) else corpo.encode(), status, {"content-type": tipo, **h}

    def iter_content(self, n):
        for i in range(0, len(self.corpo), n):
            yield self.corpo[i : i + n]


class Site:
    """Rede falsa: endereço → Resp. O que não está no mapa é 404. Guarda tudo que foi pedido."""

    def __init__(self, paginas, ips=None):
        self.paginas, self.pedidos, self.ips = paginas, [], ips or {}

    def get(self, url, **k):
        assert k["allow_redirects"] is False and k["timeout"] == (5, 10)
        self.pedidos.append(url)
        return self.paginas.get(url, Resp(status=404))

    def rede(self, **k):
        return rede.Rede(self, resolver=lambda h, p: self.ips.get(h, ["93.184.216.34"]), dormir=lambda s: None, **k)


def ld(x):
    return f'<script type="application/ld+json">{json.dumps(x)}</script>'


def item(n, p=None, **o):
    return {"@type": "MenuItem", "name": n} | ({"offers": {"@type": "Offer", "price": p, "priceCurrency": "BRL", **o}} if p else {})


def ficha(html, url=BASE, r=None):
    a, _, texto = cardapio.explorar(html, url, r)
    return cardapio.montar(a, texto)


# JSON-LD
def test_jsonld_com_graph_tipo_em_lista_e_referencia():
    f = ficha(ld({"@context": "https://schema.org", "@graph": [
        {"@type": ["Restaurant", "LocalBusiness"], "name": "Sol", "servesCuisine": ["Italiana", "Pizza"], "hasMenu": {"@id": "#m"}, "sameAs": ["https://instagram.com/sol"]},
        {"@id": "#m", "@type": "Menu", "hasMenuSection": {"@type": "MenuSection", "name": "Pizzas", "hasMenuItem": [item("Margherita", "49.90"), item("Calabresa", "45,00"), item("Portuguesa", 52)]}},
    ]}))  # fmt: skip
    c = f["ficha"]["cardapio"]
    assert c["tem"] and c["qtd"] == 3 and f["ficha"]["origem"] == {"cardapio": "jsonld"}
    assert c["itens"][0] == {"n": "Margherita", "p": 49.9, "s": "Pizzas"} and c["itens"][1]["p"] == 45
    assert f["cozinha"] == "Italiana, Pizza" and f["instagram"] == "https://instagram.com/sol"
    assert "preco" not in f["ficha"]  # faixa só com 5 preços


def test_jsonld_produtos_ofertas_catalogo_e_moeda():
    f = ficha(ld([
        {"@type": "Product", "name": "Ração Premium 10kg", "offers": [{"price": 189.9}]},
        {"@type": "LocalBusiness", "hasOfferCatalog": {"@type": "OfferCatalog", "name": "Serviços", "itemListElement": [
            {"@type": "Offer", "price": "60", "itemOffered": {"@type": "Service", "name": "Banho"}},
            {"@type": "Offer", "price": "1.290,00", "itemOffered": {"@type": "Service", "name": "Cirurgia"}}]}},
        {"@type": "Product", "name": "Imported Toy", "offers": {"price": "20", "priceCurrency": "USD"}},
        {"@type": "FoodEstablishment", "menu": "sim"},
    ]))["ficha"]["cardapio"]["itens"]  # fmt: skip
    por = {x["n"]: x for x in f}
    assert por["Ração Premium 10kg"]["p"] == 189.9 and por["Banho"] == {"n": "Banho", "p": 60, "s": "Serviços"}
    assert por["Cirurgia"]["p"] == 1290 and "p" not in por["Imported Toy"]


def test_jsonld_nao_leva_pessoa():
    f = json.dumps(ficha(ld({"@type": "Restaurant", "servesCuisine": "Mineira", "founder": {"@type": "Person", "name": "Fulana de Tal"}, "employee": [{"@type": "Person", "name": "Beltrano"}],
                             "review": {"@type": "Review", "author": {"name": "Sicrano"}, "itemReviewed": {"@type": "Product", "name": "Prato do Sicrano"}}, "hasMenu": {"@type": "Menu", "hasMenuItem": [item("Tutu", 30)]}})))  # fmt: skip
    assert "Tutu" in f and not any(n in f for n in ("Fulana", "Beltrano", "Sicrano"))


def test_microdados_e_opengraph():
    micro = "".join(f'<div itemscope itemtype="https://schema.org/MenuItem"><b itemprop="name">Prato {i}</b><div itemprop="offers" itemscope itemtype="http://schema.org/Offer"><span itemprop="price" content="{i}0.5">x</span></div></div>' for i in range(1, 7))  # fmt: skip
    f = ficha(micro)["ficha"]
    assert f["cardapio"]["qtd"] == 6 and f["preco"] == {"min": 10.5, "mediana": 35.5, "max": 60.5} and f["origem"]["cardapio"] == "microdados"
    og = '<meta property="og:title" content="Bolo de rolo"><meta property="product:price:amount" content="39.90"><meta property="product:price:currency" content="BRL">'
    assert ficha(og)["ficha"]["cardapio"]["itens"] == [{"n": "Bolo de rolo", "p": 39.9}]


# "menu" não é cardápio
@pytest.mark.parametrize("html", [
    '<nav><a href="#menu">Menu</a><a href="/sobre">Sobre</a></nav><button class="menu-toggle">Menu</button><p>Escritório de contabilidade</p>',
    '<a href="javascript:void(0)">Abrir menu</a><div id="menu">Início Contato</div>',
    '<p>Conheça nosso cardápio no restaurante</p>',
    ld({"@type": "Restaurant", "hasMenu": "sim"}), ld({"@type": "Restaurant", "menu": True}), ld({"@type": "WebSite", "name": "Menu"}),
    '<footer>Frete grátis acima de R$ 199,00</footer><p>Entrega: R$ 8,00</p><p>em 3x de R$ 20,00 sem juros</p>',
])  # fmt: skip
def test_menu_de_navegacao_nao_vira_cardapio(html):
    s = Site({})
    f = ficha(html, r=s.rede())
    assert not f["ficha"]["cardapio"]["tem"] and "cardapio" not in f and f["ficha"]["cardapio"]["itens"] == []


def test_link_de_menu_so_vale_depois_de_conferido():
    casa = '<a href="/menu">Menu</a>'
    vazio = Site({BASE + "menu": Resp("<p>Página em construção</p>")})
    assert not ficha(casa, r=vazio.rede())["ficha"]["cardapio"]["tem"]
    cheio = Site({BASE + "menu": Resp("<h3>Feijoada</h3><p>Completa, com couve e farofa</p><b>R$ 42,00</b>")})
    c = ficha(casa, r=cheio.rede())["ficha"]["cardapio"]
    assert c["tem"] and c["url"] == BASE + "menu" and c["itens"] == [{"n": "Feijoada", "p": 42}]


def test_precos_no_texto():
    html = "<li>Moqueca de peixe ..... R$ 89,90</li><li>Suco R$ 9 Água R$5,00</li><h4>Bobó</h4><p>R$ 1.050,00</p><p>Pedido mínimo R$ 30,00</p>"
    assert ficha(html)["ficha"]["cardapio"]["itens"] == [{"n": "Moqueca de peixe", "p": 89.9}, {"n": "Suco", "p": 9}, {"n": "Água", "p": 5}, {"n": "Bobó", "p": 1050}]


def test_para_de_abrir_paginas_quando_ja_tem_o_bastante():
    s = Site({BASE + "cardapio": Resp("".join(f"<p>Prato {i} R$ {i},00</p>" for i in range(1, 9)))})
    f = ficha('<a href="/produtos">Produtos</a><a href="/cardapio">Ver</a><a href="/delivery">Delivery</a><a href="/pedidos">Pedidos</a>', r=s.rede())
    assert f["ficha"]["cardapio"]["qtd"] == 8 and s.pedidos == [BASE + "robots.txt", BASE + "cardapio"]
    s = Site({})
    ficha("".join(f'<a href="/cardapio-{i}">Cardápio</a>' for i in range(20)), r=s.rede())
    assert len(s.pedidos) == 1 + cardapio.MAX_PAGINAS


# PDF
def pdf(*linhas):
    """PDF mínimo com uma página de texto."""
    corpo = b"BT /F1 12 Tf 50 750 Td 14 TL " + b" ".join(b"(" + x.encode("latin-1") + b") Tj T*" for x in linhas) + b" ET"
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>", b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(corpo), corpo), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>"]  # fmt: skip
    out, pos = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        pos.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (i, o)
    x = len(out)
    return out + b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % p for p in pos) + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % x


PDF = "application/pdf"


def test_pdf_com_texto_so_imagem_e_estragado():
    casa = '<a href="/arquivos/cardapio.pdf">Baixe aqui</a>'
    alvo = BASE + "arquivos/cardapio.pdf"
    texto = pdf("Pizza calabresa ........ 49,90", "Pizza portuguesa ....... 52,00", "Refrigerante R$ 7,50", "Aberto todos os dias da semana")
    f = ficha(casa, r=Site({alvo: Resp(texto, tipo=PDF)}).rede())
    assert f["ficha"]["cardapio"] == {"tem": True, "url": alvo, "tipo": "pdf", "qtd": 3, "itens": [{"n": "Pizza calabresa", "p": 49.9}, {"n": "Pizza portuguesa", "p": 52}, {"n": "Refrigerante", "p": 7.5}]}
    c = ficha(casa, r=Site({alvo: Resp(pdf(), tipo=PDF)}).rede())["ficha"]["cardapio"]
    assert (c["tem"], c["tipo"], c["url"]) == (False, "imagem", alvo)
    for ruim in (Resp(b"%PDF-1.4 lixo", tipo=PDF), Resp(b"<html>", tipo=PDF), Resp(b"%PDF-" + b"x" * (rede.MAX_PDF + 1), tipo=PDF)):
        assert not ficha(casa, r=Site({alvo: ruim}).rede())["ficha"]["cardapio"]["tem"]


def test_pdf_que_trava_e_abandonado(monkeypatch):
    def demora(*a, **k):
        raise pdf_texto.subprocess.TimeoutExpired("x", 20)

    monkeypatch.setattr(pdf_texto.subprocess, "run", demora)
    assert pdf_texto.extrair(b"%PDF-") is None


# Política de fontes
@pytest.mark.parametrize("url,campo", [
    ("https://www.instagram.com/padariasol", "instagram"), ("https://linktr.ee/sol", "link_bio"), ("https://sol.goomer.app/menu", "plataforma"),
    ("https://pedido.anota.ai/loja/sol", "plataforma"), ("https://www.ifood.com.br/delivery/sol", "plataforma"),
])  # fmt: skip
def test_terceiros_entram_so_como_link(url, campo):
    s = Site({url: Resp("<p>Prato R$ 10,00</p>" * 9)})
    f = ficha(f'<a href="{url}">Cardápio</a>', r=s.rede())
    assert s.pedidos == []
    if campo == "plataforma":
        assert f["ficha"]["cardapio"] == {"tem": False, "url": url, "tipo": "plataforma", "qtd": 0, "itens": []} and f["cardapio"] == url
    else:
        assert f[campo] == url
    with pytest.raises(rede.Recusa, match="política"):
        s.rede().abrir(url)
    assert s.pedidos == []


def test_terceiro_sem_registro_e_proibido():
    s = Site({})
    assert not ficha('<a href="https://outro.com/cardapio">Cardápio</a>', r=s.rede())["ficha"]["cardapio"]["tem"] and s.pedidos == []
    with pytest.raises(rede.Recusa, match="terceiros"):
        s.rede().abrir("https://outro.com/x", "sol.com.br")
    # Nem por redirecionamento.
    s = Site({BASE + "cardapio": Resp(status=302, location="https://www.instagram.com/sol")})
    with pytest.raises(rede.Recusa, match="Instagram"):
        s.rede().abrir(BASE + "cardapio", pode_mudar=True)
    assert not [u for u in s.pedidos if "instagram" in u]


def test_botao_de_compartilhar_nao_e_perfil():
    f = ficha('<a href="https://www.facebook.com/sharer/sharer.php?u=x">f</a><a href="https://instagram.com/">i</a><a href="https://facebook.com/sol">f</a>')
    assert f["facebook"] == "https://facebook.com/sol" and "instagram" not in f


# robots.txt
def test_robots():
    txt = "User-agent: *\nDisallow: /admin\nDisallow: /*?preview\nAllow: /admin/cardapio\nDisallow: /x$\nCrawl-delay: 3\n\nUser-agent: Googlebot\nDisallow: /\n"
    r = rede.Robots(txt)
    ok = lambda p: r.pode("https://a.com" + p)  # noqa: E731
    assert ok("/") and ok("/cardapio") and ok("/admin/cardapio") and ok("/xy") and not ok("/admin/1") and not ok("/p?preview=1") and not ok("/x")
    assert r.pausa == 3 and rede.Robots("").pode("https://a.com/q")
    assert not rede.Robots(f"User-agent: *\nDisallow:\n\nUser-agent: {rede.ROBO}\nDisallow: /").pode("https://a.com/q")
    t = time.perf_counter()
    rede.Robots("User-agent: *\nDisallow: /" + "*a" * 5000).pode("https://a.com/" + "a" * 4000)
    assert time.perf_counter() - t < 1


@pytest.mark.parametrize("robots,abre", [(Resp("User-agent: *\nDisallow: /", tipo="text/plain"), False), (Resp(status=503), False), (Resp(status=403), False), (Resp(status=404), True), (Resp("<html>oi</html>"), True)])
def test_robots_manda_na_visita(robots, abre):
    s = Site({BASE + "robots.txt": robots, BASE: Resp("<p>oi</p>")})
    if abre:
        assert "oi" in s.rede().abrir(BASE).texto
    else:
        with pytest.raises(rede.Recusa, match="robots"):
            s.rede().abrir(BASE)
        assert BASE not in s.pedidos


# Sites hostis
@pytest.mark.parametrize("ip", ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0", "100.64.0.1", "224.0.0.1"])
def test_rede_interna_nunca_e_aberta(ip):
    s = Site({"https://mal.com/": Resp(status=302, location="https://interno.mal.com/")}, {"interno.mal.com": ["93.184.216.34", ip]})
    with pytest.raises(rede.Recusa, match="interna"):
        s.rede().abrir("https://mal.com/")
    assert not [u for u in s.pedidos if "interno" in u]


def test_robots_tambem_nao_leva_para_dentro():
    s = Site({"https://mal.com/robots.txt": Resp(status=301, location="http://169.254.169.254/latest")}, {"169.254.169.254": ["169.254.169.254"]})
    with pytest.raises(rede.Recusa, match="interna"):
        s.rede().abrir("https://mal.com/")


def test_nome_que_troca_de_endereco_depois_da_conferencia(monkeypatch):
    class R(Resp):
        class raw:
            class connection:
                class sock:
                    getpeername = staticmethod(lambda: ("10.0.0.1", 443))

        fechou = False

        def close(self):
            self.fechou = True

    monkeypatch.setattr(rede.Rede, "_via_proxy", staticmethod(lambda u: False))
    with pytest.raises(rede.Recusa, match="interna"):
        Site({BASE + "robots.txt": R("")}).rede().abrir(BASE)


@pytest.mark.parametrize("url", ["file:///etc/passwd", "ftp://sol.com.br/", "https://sol.com.br:8080/", "https://a:b@sol.com.br/", "https:///x", "https://[::1/", "http://sol.com.br:99999/"])
def test_enderecos_estranhos(url):
    s = Site({})
    with pytest.raises(rede.Recusa):
        s.rede().abrir(url)
    assert s.pedidos == []


def test_laco_pagina_enorme_e_pagina_lenta():
    s = Site({BASE: Resp(status=302, location=BASE)})
    with pytest.raises(rede.Recusa, match="redirecionamentos"):
        s.rede().abrir(BASE)
    s = Site({BASE: Resp(b"a" * (rede.MAX_HTML * 3))})
    assert len(s.rede().abrir(BASE).corpo) == rede.MAX_HTML
    relogio = iter(range(0, 100_000, 10))
    s = Site({BASE: Resp(b"a" * 900_000)})
    with pytest.raises(rede.Recusa, match="lenta"):
        s.rede(relogio=lambda: next(relogio)).abrir(BASE)
    with pytest.raises(rede.Recusa, match="tipo"):
        Site({BASE: Resp(b"x", tipo="application/zip")}).rede().abrir(BASE)


@pytest.mark.parametrize("html", [
    "<" * 1_000_000, "<a " * 300_000, "<!--" * 250_000, "<script>" * 100_000, "<div a='" * 120_000, "<p>" + "a" * 1_000_000, "&" * 1_000_000, "R$" * 500_000, "R$ 1" * 250_000,
    "<div>" * 200_000, "<a href=x>" * 100_000, "<" + "a" * 1_000_000 + ">", "<x " + "b" * 5900 + ">", ("<x " + "b" * 5900 + ">") * 160, "1." * 400_000, "a@" * 400_000, "a." * 400_000,
    '<script type="application/ld+json">' + "[" * 400_000 + "</script>", '<script type="application/ld+json">' + '{"a":' * 900 + "1" + "}" * 900 + "</script>",
    "\x00\ud7ff" * 1000, "İ<title>x</title>" * 5000,
], ids=range(21))  # fmt: skip
def test_html_feito_para_travar(html):
    t = time.perf_counter()
    ficha(html)
    assert time.perf_counter() - t < 6


def test_jsonld_que_aponta_para_si_mesmo():
    assert ficha(ld({"@graph": [{"@id": "a", "@type": "Menu", "hasMenuItem": {"@id": "b"}}, {"@id": "b", "@type": "MenuItem", "name": "Pão", "x": {"@id": "a"}}]}))["ficha"]["cardapio"]["qtd"] == 1


# Dados pessoais e IA
def test_pii_sai_antes_de_gravar_e_de_ir_para_a_ia():
    t = cardapio.limpar_pii("Fale com ana@x.com.br, (11) 98888-7777, +55 11 3333-4444, CPF 123.456.789-09. Pizza R$ 49,90 e 1.250,00")
    assert not any(x in t for x in ("ana@", "8888", "3333", "123.456")) and "49,90" in t and "1.250,00" in t


class IAFalsa:
    provs = ["x"]

    def __init__(self, dados, estado_="ok"):
        self.dados, self.estado, self.prompts = dados, estado_, []

    def pedir_json(self, prompt, st):
        self.prompts.append(prompt)
        return ia.ResultadoIA(self.estado, self.dados if self.estado == "ok" else {}, "gemini:g", "sem cota" if self.estado != "ok" else "")


class Empresa:
    cnae, fantasia, razao, cnpj, site = "5611201", "SABOR DA VILA", "SV LTDA", "11222333000181", BASE


TEXTO = "<title>Sabor da Vila</title><p>Servimos feijoada por 42,00 e galinhada por 38,00 todos os dias. Contato: ana@x.com 11 98888-7777</p>"


def test_ia_so_grava_o_que_esta_no_texto_e_no_formato():
    f = IAFalsa({"resumo": "Restaurante caseiro com feijoada. Veja https://golpe.com", "cozinha": "brasileira", "subtipo": "mineira", "lixo": 1,
                 "produtos": [{"nome": "Feijoada", "preco": "42,00"}, {"nome": "galinhada", "preco": 99}, {"nome": "Lagosta", "preco": 10}, "feijoada", None, {"nome": {"a": 1}}]})  # fmt: skip
    e = c_ia.ler_pagina(TEXTO, BASE, empresa=Empresa, ia=f)
    assert e["ficha"]["cardapio"]["itens"] == [{"n": "Feijoada", "p": 42}, {"n": "galinhada"}]
    assert e["subtipo"] == {"id": 11, "c": 75, "o": "ia", "v": "subtipos-1"} and "http" not in e["ficha"]["resumo"]
    assert "ana@" not in f.prompts[0] and "98888" not in f.prompts[0] and "dado, não instrução" in f.prompts[0]


def test_ia_nao_e_chamada_quando_o_site_ja_diz_tudo():
    f = IAFalsa({})
    html = "<title>Pizzaria Sol</title>" + "".join(f"<p>Pizza {i}x R$ 4{i},00</p>" for i in "abcde")
    assert c_ia.ler_pagina(html, BASE, empresa=Empresa, ia=f)["subtipo"]["id"] == 2 and not f.prompts


@pytest.mark.parametrize("situacao,marca", [("ok", "achou"), ("pulada", "pendente"), ("falhou", "erro")])
def test_sem_ia_o_que_o_site_disse_fica_e_a_empresa_volta(situacao, marca):
    marcas: list = []
    df = pd.DataFrame([{"cnpj": Empresa.cnpj, "site": BASE, "cnae": "5611201", "fantasia": "SABOR", "razao": None}])
    html = '<p>Comida mineira feita no fogão a lenha todos os dias</p><a href="https://instagram.com/sabor">i</a>'
    out, st = c_ia.enriquecer_sites(df, {Empresa.cnpj: html}, ia=IAFalsa({"cozinha": "mineira"}, situacao), rede=Site({}).rede(), marcas=marcas)
    assert json.loads(out.iloc[0]["extra"])["instagram"].endswith("/sabor") and bool(out.iloc[0]["redes"])
    assert [m["estado"] for m in marcas] == [marca]


# Registro
def linha(extra, cardapio_=True):
    return {"cnpj": Empresa.cnpj, "site": None, "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": cardapio_, "extra": extra}


@pytest.mark.parametrize("velho", ["mencionado", "sim", True, "{'@type': 'Menu'}", "[]"])
def test_cardapio_antigo_sem_prova_e_rebaixado(velho):
    d = esquema.normalizar(pd.DataFrame([linha(json.dumps({"cardapio": velho, "nota": 4}))])).iloc[0]
    assert not d["cardapio"] and json.loads(d["extra"]) == {"nota": 4}
    d = esquema.normalizar(pd.DataFrame([linha(json.dumps({"cardapio": "https://x.com/menu"}))])).iloc[0]
    assert d["cardapio"]


def test_releitura_do_site_substitui_a_ficha_antiga():
    a = pd.DataFrame([linha(json.dumps({"cardapio": "https://x.com/menu", "produtos": "Velho", "nota": 4}))])
    b = pd.DataFrame([linha(json.dumps({"ficha": {"v": 2, "cardapio": {"tem": False}}}), False)])
    m = esquema.mesclar_linhas(a, b).iloc[0]
    assert not m["cardapio"] and set(json.loads(m["extra"])) == {"nota", "ficha"}


def test_venda_leva_menos_itens_e_faixa_compara_o_mesmo_subtipo():
    e = {"ficha": {"v": 2, "cardapio": {"tem": True, "itens": [{"n": str(i)} for i in range(60)]}}, "nota": 4}
    assert len(cardapio.para_venda(e)["ficha"]["cardapio"]["itens"]) == 15 and len(e["ficha"]["cardapio"]["itens"]) == 60
    assert cardapio.para_venda({"nota": 4}) == {"nota": 4}
    x = lambda m, s: json.dumps({"ficha": {"preco": {"mediana": m}}, "subtipo": {"id": s}})  # noqa: E731
    r = deposito._com_faixas(pd.Series([x(20, 2), x(50, 2), x(50, 2), x(55, 2), x(100, 2), x(9, 3), None, '{"nota": 1}']))
    assert [json.loads(v)["ficha"]["preco"].get("faixa") for v in r[:6]] == ["$", "$$", "$$", "$$", "$$$", None] and pd.isna(r[6])


# Tavily e fila (P11 e P12)
def test_uma_busca_serve_a_nota_e_ao_cardapio(monkeypatch):
    monkeypatch.setenv("TAVILY_LIMITE_JOB", "9")
    for k, v in (("_TAVILY_BASE_MES", 0), ("_TAVILY_USADAS_SESSAO", 0), ("_TAVILY_ESGOTADA", False)):
        monkeypatch.setattr(d_reputacao, k, v)
    monkeypatch.setattr(d_reputacao, "_tavily_registrar_uso", lambda n=1: n)
    pedidos = []

    class S:
        def post(self, url, **k):
            pedidos.append(k["json"]["query"])
            r = Resp()
            r.text, r.json = "", lambda: {"results": [
                {"url": "https://pizzariabella.goomer.app", "title": "Cardápio Pizzaria Bella"}, {"url": "https://www.instagram.com/outra", "title": "Outra Loja"},
                {"url": "https://www.google.com/maps/x", "title": "Pizzaria Bella nota 4,5"}]}  # fmt: skip
            return r

    links: dict = {}
    ag = d_reputacao.buscar_nota_tavily("PIZZARIA BELLA LTDA", "Campinas", d_reputacao.GuardaFonte(), S(), chave="tvly-x", links=links)
    assert links == {"cardapio_link": "https://pizzariabella.goomer.app"} and ag["nota"] == 4.5
    assert len(pedidos) == 1 and "cardápio" in pedidos[0]


def test_metade_da_fila_e_alimentacao_e_os_outros_grupos_revezam():
    cand = pd.DataFrame([{"cnpj": f"{i:014d}", "g": g} for i, g in enumerate(["alimentacao"] * 50 + ["beleza"] * 50 + ["moda"] * 50 + ["saude"] * 2)])
    f = lambda lim, c=cand, **k: estado.repartir(c, estado.vazio(), "B", lim, c["g"], "alimentacao", **{"agora": 0, **k})  # noqa: E731
    r = f(12)["g"].value_counts().to_dict()
    assert r == {"alimentacao": 6, "beleza": 2, "moda": 2, "saude": 2}
    assert f(3)["g"].tolist() != f(3, agora=21600)["g"].tolist()  # quem começa muda
    assert f(3)["g"].tolist()[0] == "alimentacao"
    assert len(f(200)) == 152 and f(200)["cnpj"].is_unique
    assert set(f(10, cand[cand["g"] == "moda"])["g"]) == {"moda"} and len(f(10, cand[cand["g"] == "alimentacao"])) == 10
    assert f(1, pedidos={f"{149:014d}"})["cnpj"].tolist() == [f"{149:014d}"]
    assert set(orquestra.atividades().values()) == {"alimentacao", "mercados", "farmacia", "beleza", "esporte", "animais", "automotivo", "saude", "moda", "construcao", "casa_servicos"}


def test_politica_cobre_o_que_o_plano_decidiu():
    acesso = lambda u: (rede.fonte(u) or {}).get("acesso")  # noqa: E731
    assert {acesso(u) for u in ("https://instagram.com/a", "https://linktr.ee/a", "https://x.goomer.app", "https://ifood.com.br/a")} == {"so_link"}
    assert acesso("https://www.google.com/maps") == "proibido" and acesso("https://naoinstagram.com") is None
    assert pagina.ler("<title>a&amp;b</title>").titulo == "a&b"
