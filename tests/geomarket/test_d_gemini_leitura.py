import json

import pandas as pd
import requests

from geomarket.enriquecimento import c_ia, d_leitura, d_reputacao, orquestra


class R:
    def __init__(self, status=200, data=None):
        self.status_code = status
        self.ok = status < 400
        self._data = data or {}
        self.text = json.dumps(self._data)
        self.headers = {}

    def json(self):
        return self._data

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(str(self.status_code), response=self)


def test_timeout_modelo_lite_e_contadores(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "g")
    monkeypatch.setenv("GROQ_API_KEY", "q")
    monkeypatch.setenv("IA_MAX_GEMINI", "2")
    monkeypatch.setenv("IA_MAX_GROQ", "1")
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    monkeypatch.setattr(c_ia, "_CACHE_MODELOS", {})
    nomes = ["gemini-9-flash", "gemini-8-flash", "gemini-7-flash", "gemini-6-flash", "gemini-9-flash-lite"]
    monkeypatch.setattr(
        c_ia.requests, "get",
        lambda *a, **k: R(200, {"models": [{"name": "models/" + n, "supportedGenerationMethods": ["generateContent"]} for n in nomes]}),
    )
    monkeypatch.setattr(c_ia, "modelo_groq", lambda chave="": "openai/gpt-oss-20b")
    ia = orquestra.d_leitura_ia()
    chamadas = []

    class S:
        def post(self, url, headers=None, json=None, timeout=None):
            chamadas.append((url, timeout))
            if "generativelanguage" in url:
                raise requests.ReadTimeout("demorou")
            return R(200, {"choices": [{"message": {"content": '{"nota": 4.1}'}}]})

    ia.sessao = S()
    st = {}
    r = d_leitura.ler_com_ia(ia, "Empresa Teste", "Rio Branco", [("https://empresa.example", "<p>Nota 4,1 em 20 avaliações</p>")], st)
    assert r and r["nota"] == 4.1
    assert chamadas[0][0].endswith("gemini-9-flash-lite:generateContent")
    assert chamadas[0][1][1] == 60
    assert chamadas[1][1][1] == 20
    assert {p.nome: p.restantes for p in ia.provs} == {"gemini": 1, "groq": 0}
    res = d_leitura.resumo_leitura(st)
    assert res["gemini_chamadas"] == 1 and res["gemini_timeouts"] == 1 and res["groq_chamadas"] == 1


def test_texto_focado_em_notas_e_limitado():
    pagina = (
        "<p>" + "texto comum " * 1500 + "</p>"
        '<script type="application/ld+json">{"aggregateRating":{"ratingValue":"4.6","reviewCount":"31"},'
        '"review":{"author":{"name":"Fulano Revisor"}}}</script>'
        "<p>Avaliações no Google: 4,6 estrelas. Contato 123.456.789-09</p>"
        '<a href="https://www.instagram.com/empresa_teste/">insta</a>'
    )
    busca = "<p>Empresa Teste tem 4.6/5 de 31 reviews</p>"
    p = d_leitura.prompt_leitura("Empresa Teste", "Rio Branco", [("https://empresa.example", pagina), ("busca", busca)])
    assert "4,6 estrelas" in p and '"reviewCount": "31"' in p
    assert "31 reviews" in p
    assert "https://www.instagram.com/empresa_teste/" in p
    assert "Fulano Revisor" not in p and "123.456.789-09" not in p
    corpo = p[p.index("[Fonte:"):]
    assert len(corpo) <= 7000


def test_duckduckgo_ok_e_bloqueado(monkeypatch):
    monkeypatch.setattr(d_leitura, "PAUSA_BUSCA_S", 0)
    monkeypatch.setattr(d_leitura, "_BUSCA_PARADA", [False])

    class P:
        def __init__(self, t):
            self.texto = t

    class Rede:
        def __init__(self):
            self.res = ["<p>resultado com 4 estrelas</p>", "<p>captcha</p>"]

        def abrir(self, *a, **k):
            return P(self.res.pop(0))

    rede, st = Rede(), {}
    assert d_leitura.busca_publica("Empresa", "Cidade", rede, st)
    assert d_leitura.resumo_leitura(st)["duckduckgo"] == "ok"
    assert d_leitura.busca_publica("Empresa", "Cidade", rede, st) is None
    res = d_leitura.resumo_leitura(st)
    assert res["duckduckgo"] == "bloqueada_apos_ok"
    assert res["duckduckgo_ok"] == 1 and res["duckduckgo_bloqueadas"] == 1 and res["paginas_buscadas"] == 1


def test_d_parcial_quando_429_depois_de_achar(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_x")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    monkeypatch.setenv("SCRAPE_GOOGLE_MAPS", "false")
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "false")
    monkeypatch.setattr(d_reputacao, "modelo_compound", lambda chave="": "openai/gpt-oss-20b")
    monkeypatch.setattr(d_reputacao, "PAUSA_GROUNDING", 0)

    def groq(nome, cidade, guarda, s, **k):
        if nome == "Primeira":
            guarda.registrar("groq_compound", status=200, achou=True)
            return {"nota": 4.5, "url": "https://fonte.example", "fonte": "groq_compound"}
        guarda.registrar("groq_compound", status=429, bloqueio="http_429", achou=False)
        guarda.parar("groq_compound", "HTTP 429")
        return None

    monkeypatch.setattr(d_reputacao, "buscar_nota_groq_compound", groq)
    empresas = pd.DataFrame([
        {"cnpj": "1", "razao": "Primeira", "municipio_nome": "Y"},
        {"cnpj": "2", "razao": "Segunda", "municipio_nome": "Y"},
    ])
    df, st = d_reputacao.enriquecer(empresas, limite=2, pular_autoteste=True)
    assert len(df) == 1
    assert st["estado"] == "parcial" and st["fontes_429"] == ["groq_compound"]

    class C:
        rede = None
        partes = 1
        marcas = []

        def fila(self, nome):
            return empresas

    monkeypatch.setattr(d_reputacao, "enriquecer", lambda *a, **k: (df, st))
    monkeypatch.setattr(orquestra, "d_leitura_ia", lambda partes=1: None)
    monkeypatch.setattr(orquestra.fontes_externas, "sessao", lambda: None)
    monkeypatch.setattr(orquestra, "avisar", lambda *a, **k: None)
    f = orquestra.Frente("D", "AC")
    _, extra = orquestra._frente_d(C(), f)
    assert f.estado == "parcial" and f.achados == 1
    assert extra["leitura"]["notas_total"] == 1


def test_progresso_parcial_compativel_com_worker(monkeypatch):
    enviados = []

    def post(url, json=None, headers=None, timeout=None):
        enviados.append(dict(json))
        return R(400 if json["estado"] == "parcial" else 200)

    monkeypatch.setattr(orquestra.requests, "post", post)
    orquestra.avisar(orquestra.Frente("D", "AC", estado="parcial", detalhe="2 com nota"), base="https://w.example", token="t")
    assert [e["estado"] for e in enviados] == ["parcial", "bloqueada"]
    assert enviados[1]["detalhe"].startswith("parcial:")
