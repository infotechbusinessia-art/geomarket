"""Common Crawl como plano B: quando entra, teto mensal e log só com contadores. Nenhuma chamada de rede."""

from __future__ import annotations

import gzip
import json
from datetime import UTC
from pathlib import Path

import pandas as pd
import requests

from geomarket.enriquecimento import b_sites, c_ia, cota_cc
from geomarket.enriquecimento import fontes_externas as fx
from geomarket.enriquecimento.rede import Pagina, Recusa

FIX = Path(__file__).parent / "fixtures" / "fontes_externas"
CHEIO = "<html><head><title>Pizzaria Exemplo</title></head><body>" + "".join(
    f"<p>Pizza sabor {i} com mussarela, calabresa e cebola assada no forno a lenha. R$ 4{i},90</p>" for i in range(10)
) + '<p><a href="https://wa.me/5568999990000">WhatsApp</a> <a href="https://instagram.com/pizzariaexemplo">Instagram</a></p></body></html>'
VAZIO = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>'


def warc(html: str) -> bytes:
    http = b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" + html.encode()
    return gzip.compress(b"WARC/1.0\r\nWARC-Type: response\r\n\r\n" + http)


class Resp:
    def __init__(self, status=200, conteudo=b"", texto=None):
        self.status_code = status
        self.content = conteudo
        self.text = texto if texto is not None else conteudo.decode("utf-8", "replace")
        self.headers = {}

    def json(self):
        return json.loads(self.text)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def iter_content(self, n):
        yield self.content


class SessaoCC:
    """Serve collinfo, cluster.idx, blocos e WARC de um domínio fictício exemplo.com.br."""

    def __init__(self, *, com_captura=True, status_cluster=200):
        self.pedidos = []
        self.com_captura = com_captura
        self.status_cluster = status_cluster
        self.warc = warc(CHEIO)
        reg = {"url": "https://exemplo.com.br/", "status": "200", "mime-detected": "text/html", "filename": "crawl-data/CC-MAIN-2026-51/x.warc.gz",
               "offset": "0", "length": str(len(self.warc)), "timestamp": "20261210120000"}  # fmt: skip
        self.bloco = gzip.compress(f"br,com,exemplo)/ 20261210120000 {json.dumps(reg)}\n".encode())
        self.cluster = b"br,com,aaa)/ 20260101000000\tcdx-00000.gz\t0\t10\t1\nbr,com,exemplo)/ 20261210120000\tcdx-00000.gz\t0\t" + str(len(self.bloco)).encode() + b"\t1\n"

    def get(self, url, headers=None, timeout=None, stream=False, allow_redirects=True):
        assert allow_redirects is False
        self.pedidos.append((url, dict(headers or {})))
        if url == fx.CC_COLLINFO:
            return Resp(texto=json.dumps([{"id": "CC-MAIN-2026-51"}, {"id": "CC-MAIN-2026-47"}]))
        if url.endswith("cluster.idx"):
            if self.status_cluster != 200:
                return Resp(self.status_cluster)
            return Resp(200, self.cluster)
        if "cdx-00000.gz" in url:
            return Resp(206, self.bloco if self.com_captura and b"exemplo" in self.cluster else b"")
        if url.endswith(".warc.gz"):
            return Resp(206, self.warc)
        return Resp(404)


def plano(sessao, orcamento=10):
    t = [0.0]
    esperas = []

    def dormir(s):
        esperas.append(s)
        t[0] += s

    cli = fx.Cliente(sessao, dormir=dormir, relogio=lambda: t[0])
    import tempfile

    p = fx.PlanoB(orcamento, cli=cli, pasta=Path(tempfile.mkdtemp()), relogio=lambda: t[0])
    return p, esperas


class RedeFalsa:
    def __init__(self, resposta):
        self.resposta = resposta
        self.abertas = []

    def abrir(self, url, dono="", **k):
        self.abertas.append(url)
        if isinstance(self.resposta, Exception):
            raise self.resposta
        return Pagina(url, "html", self.resposta.encode())


def empresas(site=None, email="contato@exemplo.com.br"):
    return pd.DataFrame([{"cnpj": "12345678000195", "email": email, "site": site, "pn": False}])


# ------------------------------------------------------------------ WARC e índice


def test_warc_e_escolha_de_paginas():
    html, cab = fx.extrair_html_warc(warc(CHEIO))
    assert "Pizza sabor" in html and cab["content-type"].startswith("text/html")
    linhas = [json.loads(x) for x in (FIX / "cdx_dominio.jsonl").read_text().splitlines() if x.strip()]
    esc = fx.escolher_paginas(linhas)
    assert esc[0]["url"].rstrip("/").endswith(".com.br")
    assert any("cardapio" in c["url"] for c in esc)
    assert not any("foto.jpg" in c["url"] for c in esc)
    assert fx.surt("www.Exemplo.com.br") == "br,com,exemplo"


def test_busca_no_indice_publico_e_ritmo_de_uma_a_cada_dois_segundos():
    s = SessaoCC()
    p, esperas = plano(s)
    cap = p.buscar("exemplo.com.br")
    assert cap is not None and "Pizza sabor" in cap.html
    assert cap.data == "2026-12-10" and cap.colecao == "CC-MAIN-2026-51"
    assert all("index.commoncrawl.org" not in u or u == fx.CC_COLLINFO for u, _ in s.pedidos)
    assert any("/cc-index/collections/CC-MAIN-2026-51/indexes/cluster.idx" in u for u, _ in s.pedidos)
    assert esperas and all(e >= 2.0 for e in esperas)
    assert all("infotech.business.ia@gmail.com" in h.get("User-Agent", "") for _, h in s.pedidos)
    assert p.cont.cc_tentativas == 1 and p.cont.cc_resgatados == 1 and p.cont.cc_erros == 0
    # mesmo domínio de novo: sai do cache, sem gastar cota
    p.buscar("exemplo.com.br")
    assert p.cont.cc_tentativas == 1


# ------------------------------------------------------------------ quando o plano B entra (frente B)


def test_site_no_ar_com_texto_nao_chama_common_crawl():
    s = SessaoCC()
    p, _ = plano(s)
    htmls = {}
    df = b_sites.enriquecer_por_email(empresas(), rede=RedeFalsa(CHEIO), htmls=htmls, plano_b=p)
    assert len(df) == 1 and s.pedidos == [] and p.cont.cc_tentativas == 0
    assert "common_crawl" not in str(df.iloc[0]["extra"])


def test_site_fora_do_ar_e_resgatado_pelo_common_crawl():
    s = SessaoCC()
    p, _ = plano(s)
    htmls, marcas = {}, []
    df = b_sites.enriquecer_por_email(empresas(), rede=RedeFalsa(Recusa("HTTP 503")), htmls=htmls, marcas=marcas, plano_b=p)
    assert len(df) == 1
    assert "Pizza sabor" in htmls["12345678000195"]
    extra = json.loads(df.iloc[0]["extra"])
    assert extra["fonte_pagina"] == "common_crawl" and extra["captura_em"] == "2026-12-10"
    assert marcas[-1]["fonte"] == "common_crawl" and marcas[-1]["estado"] == "achou"


def test_pagina_quase_sem_texto_chama_common_crawl():
    s = SessaoCC()
    p, _ = plano(s)
    htmls = {}
    df = b_sites.enriquecer_por_email(empresas(), rede=RedeFalsa(VAZIO), htmls=htmls, plano_b=p)
    assert p.cont.cc_tentativas == 1 and "Pizza sabor" in htmls["12345678000195"]
    assert json.loads(df.iloc[0]["extra"])["fonte_pagina"] == "common_crawl"


def test_robots_nao_e_contornado_e_sem_dominio_nao_consulta():
    s = SessaoCC()
    p, _ = plano(s)
    b_sites.enriquecer_por_email(empresas(), rede=RedeFalsa(Recusa("robots.txt proíbe")), plano_b=p)
    b_sites.enriquecer_por_email(empresas(email="dono@gmail.com"), rede=RedeFalsa(Recusa("HTTP 503")), plano_b=p)
    assert s.pedidos == [] and p.cont.cc_tentativas == 0


def test_frente_c_usa_common_crawl_quando_nao_ha_html(monkeypatch):
    s = SessaoCC()
    p, _ = plano(s)
    df = pd.DataFrame([{"cnpj": "12345678000195", "site": "https://exemplo.com.br/", "cnae": "5611201", "fantasia": "Pizzaria", "razao": "PIZZARIA X", "pn": False}])
    ia = c_ia.nova_ia()
    monkeypatch.setattr(ia, "pedir_json", lambda *a, **k: (_ for _ in ()).throw(AssertionError("sem IA no teste")) if False else None, raising=False)
    out, st = c_ia.enriquecer_sites(df, {}, limite=1, marcas=(m := []), rede=RedeFalsa(Recusa("HTTP 403")), ia=_IAMuda(), plano_b=p)
    assert len(out) == 1 and p.cont.cc_tentativas == 1
    assert json.loads(out.iloc[0]["extra"])["fonte_pagina"] == "common_crawl"
    assert m[-1]["fonte"] == "common_crawl"


class _IAMuda:
    provs: list = []

    def pedir_json(self, *a, **k):
        raise AssertionError("IA não deveria ser chamada")

    def disjuntor(self):
        return False


# ------------------------------------------------------------------ teto e erros


def test_teto_do_job_limita_tentativas():
    s = SessaoCC(com_captura=False)
    p, _ = plano(s, orcamento=2)
    for d in ("a.com.br", "b.com.br", "c.com.br", "d.com.br"):
        assert p.buscar(d) is None
    assert p.cont.cc_tentativas == 2 and not p.disponivel()


def test_429_desliga_plano_b_sem_lancar():
    s = SessaoCC(status_cluster=429)
    p, _ = plano(s)
    assert p.buscar("exemplo.com.br") is None
    assert p.parado and p.cont.cc_erros == 1
    n = len(s.pedidos)
    assert p.buscar("outro.com.br") is None
    assert len(s.pedidos) == n


def test_erro_de_rede_desliga_plano_b():
    class Quebrada(SessaoCC):
        def get(self, url, **k):
            if url == fx.CC_COLLINFO:
                raise requests.ConnectionError("x")
            return super().get(url, **k)

    p, _ = plano(Quebrada())
    assert p.buscar("exemplo.com.br") is None
    assert p.cont.cc_erros == 1 and p.cont.cc_tentativas == 1 and p.parado


def test_cota_mensal_reserva_por_uf_e_nunca_passa_de_1500():
    c = cota_cc.abrir(None)
    total = 0
    for i in range(200):
        partes = cota_cc.reservar(c, f"e{i}", ["AC", "SP", "MG"])
        for uf, n in partes.items():
            cota_cc.acertar(c, f"e{i}", uf, n)
            total += n
        cota_cc.fechar(c, f"e{i}")
    assert total <= 1500 and c["usadas"] == total
    assert cota_cc.POR_EXECUCAO == 12
    # reserva de UF que morreu conta como gasta
    c2 = cota_cc.abrir(None)
    cota_cc.reservar(c2, "x", ["AC"])
    assert cota_cc.fechar(c2, "x") == 12 and c2["usadas"] == 12
    # mês novo zera
    from datetime import datetime

    assert cota_cc.abrir({**c, "mes": "2000-01"}, datetime(2027, 2, 1, tzinfo=UTC))["usadas"] == 0


def test_orcamento_vem_da_reserva_do_job(monkeypatch):
    monkeypatch.setenv("CC_LIMITE_JOB", "0")
    assert fx.orcamento_do_job() == 0
    monkeypatch.setenv("CC_LIMITE_JOB", "5")
    assert fx.orcamento_do_job() == 5
    monkeypatch.delenv("CC_LIMITE_JOB")
    assert fx.orcamento_do_job() == cota_cc.POR_EXECUCAO


def test_log_so_tem_contadores(capsys):
    p, _ = plano(SessaoCC())
    p.buscar("exemplo.com.br")
    print(p.cont.linha())
    saida = capsys.readouterr().out.strip()
    d = json.loads(saida)
    assert set(d) == {"cc_tentativas", "cc_resgatados", "cc_erros"}
    assert "exemplo" not in saida and "12345678" not in saida and "Pizza" not in saida


def test_sem_codigo_do_jina():
    fonte = Path(fx.__file__).read_text(encoding="utf-8").lower()
    assert "jina" not in fonte


def test_email_vazio_nan_nao_quebra_a_frente_b():
    assert b_sites.dominio_do_email(float("nan")) is None
    assert b_sites.dominio_do_email(None) is None
    df = pd.DataFrame([{"cnpj": "12345678000195", "email": float("nan"), "site": "https://exemplo.com.br/"}])
    assert len(b_sites.enriquecer_por_email(df, rede=RedeFalsa(CHEIO))) == 1
