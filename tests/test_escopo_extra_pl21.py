from datetime import date

from geomarket.enriquecimento import cc_cnpj, indice_reputacao, roteador_llm


def test_cnpj_valido():
    assert cc_cnpj.cnpj_valido("11222333000181")
    assert not cc_cnpj.cnpj_valido("11222333000182")
    assert not cc_cnpj.cnpj_valido("00000000000000")


def test_dominio_br_sufixos():
    assert cc_cnpj.dominio_br("https://cmbarra.ba.gov.br/x") == "ba.gov.br"
    assert cc_cnpj.dominio_br("https://www.loja.com.br/") == "loja.com.br"
    assert cc_cnpj.dominio_br("https://example.com/") is None


def test_wet_streaming(tmp_path):
    import gzip

    def reg(url, texto):
        corpo = texto.encode()
        cab = "WARC/1.0\r\nWARC-Type: conversion\r\nWARC-Target-URI: " + url + "\r\nWARC-Date: 2026-12-01T00:00:00Z\r\nContent-Length: " + str(len(corpo)) + "\r\n\r\n"
        return cab.encode() + corpo + b"\r\n\r\n"

    p = tmp_path / "a.wet.gz"
    with gzip.open(p, "wb") as f:
        f.write(reg("https://padaria.com.br/", "CNPJ 11.222.333/0001-81 e invalido 11.222.333/0001-82"))
        f.write(reg("https://example.com/", "CNPJ 11.222.333/0001-81"))
    ach, st = cc_cnpj.extrair_wet(str(p))
    assert st["paginas"] == 2 and st["paginas_br"] == 1 and st["cnpjs_invalidos"] == 1
    assert ach == [{"cnpj": "11222333000181", "dominio": "padaria.com.br", "url": "https://padaria.com.br/", "data": "2026-12-01"}]


def test_indice_nunca_2135():
    assert indice_reputacao.calcular({"pn": True, "inicio": "20000101"}) is None
    assert indice_reputacao.calcular({"natureza": "2135"}) is None


def test_indice_faixa_e_rotulo():
    x = indice_reputacao.calcular({"inicio": "20000101", "site_no_ar": True, "ano_copyright": 2026, "sancao": True}, hoje=date(2027, 1, 2))
    assert x["rotulo"] == "índice Geo Market"
    assert 0 <= x["indice"] <= 100
    assert x["componentes"]["sancao"] == -40
    y = indice_reputacao.calcular({"inicio": "20000101", "site_no_ar": True, "ano_copyright": 2026}, hoje=date(2027, 1, 2))
    assert y["indice"] > x["indice"] and y["sancao_verificada"] is False


def test_roteador_desligado_por_padrao(monkeypatch):
    for v in ("GEMINI_API_KEY", "GROQ_API_KEY", "WORKERS_AI_LIGADO", "OPENROUTER_API_KEY", "WORKERS_AI_API_TOKEN"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.delenv("GEOMARKET_CLOUDFLARE_API_TOKEN", raising=False)
    assert roteador_llm.provedores_disponiveis() == []
    r = roteador_llm.extrair("texto de empresa")
    assert r.estado == "pulada"


def test_roteador_fallback(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "g")
    monkeypatch.setenv("GROQ_API_KEY", "q")

    class R:
        def __init__(self, status, corpo):
            self.status_code, self._c = status, corpo

        def json(self):
            return self._c

    class S:
        def post(self, url, **kw):
            if "generativelanguage" in url:
                return R(429, {})
            return R(200, {"choices": [{"message": {"content": '{"segmento": "padaria", "servicos": ["paes"], "horario": null, "atende_online": true, "dono": "x"}'}}]})

    r = roteador_llm.extrair("Padaria", sessao=S())
    assert r.estado == "ok" and r.provedor == "groq"
    assert set(r.dados) == {"segmento", "servicos", "horario", "atende_online"}
