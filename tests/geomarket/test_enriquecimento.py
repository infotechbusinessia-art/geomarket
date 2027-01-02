"""Testes das frentes de enriquecimento (sem rede)."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from geomarket.enriquecimento import b_sites, c_ia, d_reputacao, esquema, orquestra, rede


def test_mesclar_preserva_e_une_extra(tmp_path: Path):
    a = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11222333000181", "site": "https://a.com", "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": json.dumps({"horario": "9-18"})}]
        )
    )
    b = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11.222.333/0001-81", "site": None, "sancao": True, "divida": False, "nota_faixa": 5, "redes": True, "cardapio": False, "extra": json.dumps({"instagram": "https://instagram.com/x"})}]
        )
    )
    m = esquema.mesclar_linhas(a, b)
    assert len(m) == 1
    row = m.iloc[0]
    assert row["site"] == "https://a.com"
    assert bool(row["sancao"]) and bool(row["redes"])
    assert int(row["nota_faixa"]) == 5
    extra = json.loads(row["extra"])
    assert extra["horario"] == "9-18" and "instagram" in extra


def test_juntar_extra_aceita_nan_float_dict_str():
    assert esquema._juntar_extra(float("nan"), None) is None
    assert esquema._juntar_extra(None, 3.14) is None
    assert json.loads(esquema._juntar_extra({"a": 1}, '{"b": 2}')) == {"a": 1, "b": 2}
    assert json.loads(esquema._juntar_extra('{"x": 1}', float("nan"))) == {"x": 1}
    # Merge real com NaN na coluna extra (crash do AC).
    a = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11222333000181", "site": None, "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None}]
        )
    )
    a.loc[0, "extra"] = float("nan")
    b = esquema.normalizar(
        pd.DataFrame(
            [{"cnpj": "11222333000181", "site": None, "sancao": True, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": {"nota": 4.2}}]
        )
    )
    m = esquema.mesclar_linhas(a, b)
    assert bool(m.iloc[0]["sancao"])
    assert json.loads(m.iloc[0]["extra"])["nota"] == 4.2


def test_dominio_email_ignora_gratuito():
    assert b_sites.dominio_do_email("a@gmail.com") is None
    assert b_sites.dominio_do_email("vendas@padaria.com.br") == "padaria.com.br"


def test_schema_org_cardapio_e_redes():
    html = """
    <script type="application/ld+json">
    {"@type":"Restaurant","servesCuisine":"Italiana","hasMenu":"https://x.com/menu","sameAs":["https://instagram.com/loja"],"openingHours":"Mo-Fr 11:00-22:00"}
    </script>
    """
    d = b_sites.ler_schema(html)
    assert d["cozinha"] == "Italiana"
    assert "cardapio" in d and "instagram" in d and "horario" in d


def test_ia_heuristica_sem_chave(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    assert c_ia.provedor() is None
    d = c_ia.ler_pagina("<html>Restaurante de comida italiana com cardápio digital</html>", "https://exemplo.com.br/")
    assert d["cozinha"] == "italiana" and "cardapio" not in d


def test_enriquecer_sites_baixa_html_e_conta_stats(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)

    class R:
        def __init__(self, url):
            self.status_code = 404 if url.endswith("robots.txt") else 200
            self.headers = {"content-type": "text/html"}

        def iter_content(self, n):
            yield b"<html><title>Pizzaria Sol</title>pizzaria com culin&aacute;ria italiana e cardapio</html>"

    class S:
        def get(self, url, **k):
            return R(url)

    df = pd.DataFrame([{"cnpj": "11222333000181", "site": "https://exemplo.test", "cnae": "5611201"}])
    r = rede.Rede(S(), resolver=lambda h, p: ["93.184.216.34"], dormir=lambda s: None)
    out, stats = c_ia.enriquecer_sites(df, {}, limite=5, rede=r)
    assert stats["html_baixado"] == 1 and stats["chamadas_ia"] == 0
    extra = json.loads(out.iloc[0]["extra"])
    assert extra["cozinha"] == "italiana" and extra["subtipo"]["id"] == 2 and not out.iloc[0]["cardapio"]


def test_c_reusa_html_de_b_e_cai_no_groq(monkeypatch):
    import requests

    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyDummyKey12345678901234567890ab")
    monkeypatch.setenv("GROQ_API_KEY", "gsk_dummy_groq_key_for_test_only")
    monkeypatch.setattr(c_ia, "modelos_gemini", lambda chave="": ["gemini-test-flash"])
    monkeypatch.setattr(c_ia, "modelo_groq", lambda chave="": "openai/gpt-oss-20b")

    class FakeResp:
        def __init__(self, status, payload):
            self.status_code = status
            self._payload = payload
            self.text = json.dumps(payload) if isinstance(payload, dict) else str(payload)
            self.headers = {"content-type": "application/json"}

        def json(self):
            return self._payload

        def raise_for_status(self):
            if self.status_code >= 400:
                raise requests.HTTPError(f"HTTP {self.status_code}", response=self)

    chamadas = []

    class S:
        headers: dict = {}

        def post(self, url, *a, **k):
            body = k.get("json") or {}
            chamadas.append({"url": url, "headers": dict(k.get("headers") or {}), "body": body})
            if "googleapis.com" in url:
                return FakeResp(429, {"error": {"message": "quota"}})
            assert "api.groq.com" in url
            return FakeResp(
                200,
                {"choices": [{"message": {"content": '{"cozinha": "brasileira", "cardapio": "sim"}'}}]},
            )

        def get(self, *a, **k):
            raise AssertionError("não deve baixar — HTML já veio de B")

    htmls = {"11222333000181": "<html><body>Padaria com pão artesanal, almoço executivo e café da manhã</body></html>"}
    df = pd.DataFrame([{"cnpj": "11222333000181", "site": "https://ja-tem.test"}])
    out, stats = c_ia.enriquecer_sites(df, htmls, limite=1, sessao=S())  # type: ignore[arg-type]
    assert stats["html_reusado"] == 1 and stats["html_baixado"] == 0
    assert stats["respostas_ok"] >= 1
    assert any("googleapis.com" in c["url"] for c in chamadas)
    assert any("api.groq.com" in c["url"] for c in chamadas)
    assert any(c["headers"].get("x-goog-api-key") for c in chamadas if "googleapis.com" in c["url"])
    gem_bodies = [c["body"] for c in chamadas if "googleapis.com" in c["url"]]
    assert gem_bodies and gem_bodies[0].get("generationConfig", {}).get("responseMimeType") == "application/json"
    assert "tools" not in gem_bodies[0]
    assert len(out) == 1


def test_parse_json_respostas_realistas():
    # markdown + texto
    md = 'Claro!\n```json\n{"cozinha": "italiana", "cardapio": true, "produtos": ["pizza", "massa"]}\n```\nFim.'
    p = c_ia._parse_json(md)
    assert p["cozinha"] == "italiana" and p["cardapio"] is True and "pizza" in p["produtos"]
    # gpt-oss: content vazio, JSON no reasoning
    msg = {"content": "", "reasoning": 'Pensando...\n{"cozinha": "brasileira", "preco": "$$"}\n'}
    assert c_ia._parse_json(c_ia._texto_mensagem_groq(msg))["cozinha"] == "brasileira"
    # wrapper data + horário objeto
    wrap = '{"data": {"cozinha": "japonesa", "horario": {"abre": "11", "fecha": "22"}}}'
    w = c_ia._parse_json(wrap)
    assert w["cozinha"] == "japonesa" and "abre=11" in w["horario"]
    # objeto balanceado com chave aninhada após texto
    bal = 'nota: aqui vai {"a": {"b": 1}, "cozinha": "pizza"} e fim'
    assert c_ia._parse_json(bal)["cozinha"] == "pizza"
    assert c_ia.primeiro_objeto_json("sem json") is None


def test_nota_faixa():
    assert d_reputacao.nota_faixa(None) == 0
    assert d_reputacao.nota_faixa(5) == 7
    assert d_reputacao.nota_faixa(2.5) == 4


def test_extrair_nota_maps_e_ra():
    html_maps = '{"rating": 4.2, "user_ratings_total": 128}'
    assert d_reputacao.extrair_nota_maps(html_maps) == {"nota": 4.2, "avaliacoes": 128}
    html_ra = '"finalScore": 8.4, "totalComplains": 90'
    ra = d_reputacao.extrair_nota_ra(html_ra)
    assert ra and ra["nota_ra"] == 8.4 and ra["nota"] == 4.2


def test_parse_nota_json_exige_nota_e_url():
    assert d_reputacao._parse_nota_json(
        '```json\n{"nota": 4.5, "avaliacoes": 10, "url": "https://maps.google.com/x"}\n```',
        "groq_compound",
    )["nota"] == 4.5
    assert d_reputacao._parse_nota_json('{"nota": 4.5}', "x") is None  # sem URL
    assert d_reputacao._parse_nota_json('{"nota": 0.5, "url": "https://x"}', "x") is None
    assert d_reputacao._parse_nota_json('{"nota": 9, "url": "https://x"}', "x") is None


def test_extrair_nota_tavily_ptbr():
    nome = "Atacadão"
    url = "https://maps.google.com/place/atacadao-rio-branco"
    a = d_reputacao.extrair_nota_tavily("Atacadão tem nota 4,5 e 123 avaliações no Maps", nome, url)
    assert a and a["nota"] == 4.5 and a["avaliacoes"] == 123 and a["url"].startswith("http")
    b = d_reputacao.extrair_nota_tavily("Atacadão 4.5 (1.234) estrelas", nome, url)
    assert b and b["nota"] == 4.5 and b["avaliacoes"] == 1234
    c = d_reputacao.extrair_nota_tavily("Cliente deu 4,5 estrelas ao Atacadão", nome, url)
    assert c and c["nota"] == 4.5
    # Sem menção do nome → rejeita
    assert d_reputacao.extrair_nota_tavily("Mercado X nota 4,5", nome, "https://exemplo.com/x") is None
    # Nota fora da faixa
    assert d_reputacao.extrair_nota_tavily("Atacadão nota 9,0", nome, url) is None


def test_ufs_rodizio_tres():
    from datetime import datetime, timezone

    ufs = d_reputacao.ufs_rodizio(3, agora=datetime(2026, 1, 1, 2, 0, tzinfo=timezone.utc))
    assert len(ufs) == 3 and len(set(ufs)) == 3


def test_d_sem_compound_fica_desligada(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_x")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    monkeypatch.delenv("SCRAPE_GOOGLE_MAPS", raising=False)
    monkeypatch.delenv("SCRAPE_RECLAME_AQUI", raising=False)
    monkeypatch.setenv("D_GEMINI_GROUNDING", "false")
    monkeypatch.setenv("D_TAVILY", "false")
    monkeypatch.setenv("SCRAPE_GOOGLE_MAPS", "false")
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "false")
    d_reputacao._CACHE_COMPOUND = False
    monkeypatch.setattr(d_reputacao, "modelo_compound", lambda chave="": None)
    df, stats = d_reputacao.enriquecer(pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), limite=1)
    assert stats["estado"] == "desligada" and df.empty


def test_d_autoteste_marca_quebrada_quando_compound_falha(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_x")
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    monkeypatch.setenv("D_TAVILY", "false")
    monkeypatch.setenv("SCRAPE_GOOGLE_MAPS", "false")
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "false")
    monkeypatch.setenv("D_GEMINI_GROUNDING", "false")
    monkeypatch.setattr(d_reputacao, "modelo_compound", lambda chave="": "groq/compound-mini")

    def vazio(*a, **k):
        return None

    monkeypatch.setattr(d_reputacao, "buscar_nota_groq_compound", vazio)
    monkeypatch.setattr(d_reputacao, "buscar_nota_gemini_grounding", vazio)
    monkeypatch.setattr(d_reputacao, "buscar_maps_agregado", vazio)
    monkeypatch.setattr(d_reputacao, "buscar_reclame_aqui", vazio)
    monkeypatch.setattr(d_reputacao, "buscar_nota_tavily", vazio)
    df, stats = d_reputacao.enriquecer(pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), limite=1)
    assert stats["estado"] == "quebrada" and df.empty


def test_d_tavily_cota_fica_desligada(monkeypatch):
    monkeypatch.setenv("TAVILY_API_KEY", "tvly-teste")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("SCRAPE_GOOGLE_MAPS", "false")
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "false")
    monkeypatch.setenv("D_GEMINI_GROUNDING", "false")
    monkeypatch.setenv("TAVILY_USADAS_MES", "950")
    d_reputacao._TAVILY_BASE_MES = None
    d_reputacao._TAVILY_USADAS_SESSAO = 0
    monkeypatch.setattr(d_reputacao, "modelo_compound", lambda chave="": None)
    df, stats = d_reputacao.enriquecer(pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), limite=1)
    assert stats["estado"] == "desligada" and df.empty
    assert "tavily" in str(stats.get("detalhe") or "").lower() or "tavily" in (stats.get("bloqueios") or [])


def test_ra_403_marca_bloqueado_sem_insistir(monkeypatch):
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "true")

    class R:
        status_code = 403
        text = "Forbidden"
        url = "https://www.reclameaqui.com.br/empresa/x/"
        content = b"Forbidden"

    class S:
        def get(self, *a, **k):
            return R()

    guarda = d_reputacao.GuardaFonte()
    assert d_reputacao.buscar_reclame_aqui("X", "x", guarda, S()) is None  # type: ignore[arg-type]
    assert "reclame_aqui" in guarda.paradas
    assert any(e.get("bloqueio") == "bloqueado" for e in guarda.log)


def test_prioridade_e_mesclar_arquivo(tmp_path: Path):
    assert orquestra.prioridade(10, 30) > orquestra.prioridade(10, 0)
    p = tmp_path / "atual.parquet"
    df = esquema.normalizar(
        pd.DataFrame([{"cnpj": "00000000000191", "site": "https://z.com", "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None}])
    )
    out = orquestra.mesclar(p, df)
    assert p.exists() and len(out) == 1


def test_de_privado_cifra_roundtrip():
    from geomarket.enriquecimento import de_privado

    chave = bytes.fromhex("ab" * 32)
    claro = b"parquet-bytes-fake"
    blob = de_privado.cifrar_bytes(claro, chave, "enriquecimento/atual.parquet")
    assert de_privado.decifrar_bytes(blob, chave, "enriquecimento/atual.parquet") == claro


def test_ler_privado_ac_se_houver_pacote_local():
    from pathlib import Path

    from geomarket.enriquecimento import de_privado

    root = Path.home() / "geomarket-dados" / "pacotes" / "2026-11" / "privado" / "AC"
    if not (root / "indice.bin").exists():
        return
    chave = de_privado.chave_de_env()
    # Monta o mesmo layout da release (bin concatenado).
    import tempfile

    with tempfile.TemporaryDirectory() as t:
        t = Path(t)
        bins = sorted((p for p in root.glob("*.bin") if p.stem.isdigit()), key=lambda p: int(p.stem))
        (t / "privado-AC.bin").write_bytes(b"".join(p.read_bytes() for p in bins))
        (t / "privado-AC.indice").write_bytes((root / "indice.bin").read_bytes())
        df = de_privado.ler_uf(t / "privado-AC.bin", t / "privado-AC.indice", versao="2026-11", uf="AC", chave=chave)
        assert len(df) > 1000 and "cnpj" in df.columns and "cnae" in df.columns
        food = df[(~df["pn"]) & df["cnae"].isin(orquestra.atividades())]
        assert len(food) >= 1


class _RespModelos:
    def __init__(self, ids, status=200):
        self.status_code = status
        self.ok = status < 400
        self._ids = ids

    def json(self):
        return {"data": [{"id": i} for i in self._ids]}


def test_d_escolhe_gpt_oss_quando_compound_foi_desligado(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_x")
    monkeypatch.delenv("D_COMPOUND_MODEL", raising=False)
    d_reputacao._CACHE_COMPOUND = False
    monkeypatch.setattr(d_reputacao.requests, "get", lambda *a, **k: _RespModelos(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama"] ))
    assert d_reputacao.modelo_compound() == "openai/gpt-oss-20b"
    corpo = d_reputacao._corpo_groq_busca("openai/gpt-oss-20b", "x")
    assert corpo["tools"] == [{"type": "browser_search"}] and corpo["tool_choice"] == "required"
    d_reputacao._CACHE_COMPOUND = False
    monkeypatch.setattr(d_reputacao.requests, "get", lambda *a, **k: _RespModelos(["groq/compound-mini", "openai/gpt-oss-20b"]))
    assert d_reputacao.modelo_compound() == "groq/compound-mini"
    assert "tools" not in d_reputacao._corpo_groq_busca("groq/compound-mini", "x")
    d_reputacao._CACHE_COMPOUND = False


def test_d_sem_fonte_que_responda_nao_fica_ok(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "g")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("TAVILY_API_KEY", raising=False)
    monkeypatch.setenv("SCRAPE_GOOGLE_MAPS", "false")
    monkeypatch.setenv("SCRAPE_RECLAME_AQUI", "false")
    monkeypatch.setattr(d_reputacao, "PAUSA_GROUNDING", 0)

    def cota(*a, **k):
        guarda = a[2]
        guarda.registrar("google_gemini", status=429, bloqueio="http_429")
        guarda.parar("google_gemini", "HTTP 429")
        return None

    monkeypatch.setattr(d_reputacao, "buscar_nota_gemini_grounding", cota)
    df, stats = d_reputacao.enriquecer(
        pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), limite=1, pular_autoteste=True
    )
    assert stats["estado"] == "erro" and "sem fonte" in stats["detalhe"] and df.empty

    def respondeu(*a, **k):
        a[2].registrar("google_gemini", status=200)
        return None

    monkeypatch.setattr(d_reputacao, "buscar_nota_gemini_grounding", respondeu)
    _, stats = d_reputacao.enriquecer(
        pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), limite=1, pular_autoteste=True
    )
    assert stats["estado"] == "ok"


def test_d_guarda_data_da_ultima_avaliacao_e_fechamento():
    ag = d_reputacao._parse_nota_json(
        '{"nota": 4.3, "avaliacoes": 12, "url": "https://maps.example/x", "ultima_avaliacao": "2026-11-20",'
        ' "fechado_permanente": false, "review": "texto", "autor": "Fulano"}',
        "groq_compound",
    )
    assert ag and ag["nota_data"] == "2026-11-20" and "fechado_permanente" not in ag
    assert "review" not in ag and "autor" not in ag
    assert d_reputacao._data_iso("20/11/2026") is None and d_reputacao._data_iso("2099-01-01") is None
    fechada = d_reputacao._parse_nota_json(
        '{"nota": 3.9, "url": "https://maps.example/y", "fechado_permanente": true}', "groq_compound"
    )
    assert fechada and fechada["fechado_permanente"] is True


def test_d_leitura_tira_dado_pessoal_e_pula_2135():
    from geomarket.enriquecimento import d_leitura

    t = d_leitura.texto_limpo("<html><script>x()</script><p>Nota 4,5. CPF 123.456.789-09 fone (11) 91234-5678 a@b.com</p></html>")
    assert "4,5" in t and "123.456" not in t and "91234" not in t and "a@b.com" not in t and "x()" not in t

    class Row:
        pn = True
        site = "https://exemplo.com.br"
        email = None

    class Rede:
        def abrir(self, *a, **k):
            raise AssertionError("não deve buscar página de empresário individual")

    assert d_leitura.paginas_da_empresa(Row(), Rede(), None, {}) == []
