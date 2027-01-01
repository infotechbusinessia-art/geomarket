"""Condições de cortesia, privacidade e armazenamento do Common Crawl. Sem rede."""

from __future__ import annotations

import json
import re
import sys
import tempfile
import zipfile
from pathlib import Path

import pandas as pd
import pytest
import requests

sys.path.insert(0, str(Path(__file__).parent))
from test_common_crawl_plano_b import CHEIO, RedeFalsa, Resp, SessaoCC, _IAMuda, plano, warc  # noqa: E402

from geomarket.enriquecimento import (  # noqa: E402
    b_sites,
    c_ia,
    de_privado,
    deposito,
    esquema,
    estado,
    orquestra,
)
from geomarket.enriquecimento import fontes_externas as fx  # noqa: E402
from geomarket.enriquecimento.rede import Recusa  # noqa: E402

CNPJ = "12345678000195"
RAIZ = Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
def limpar():
    fx.reiniciar()
    yield
    fx.reiniciar()


def empresa(**k):
    return pd.DataFrame([{"cnpj": CNPJ, "email": "contato@exemplo.com.br", "site": "https://exemplo.com.br/",
                          "cnae": "5611201", "fantasia": "Pizzaria Exemplo", "razao": "PIZZARIA EXEMPLO LTDA", "pn": False} | k])  # fmt: skip


@pytest.mark.parametrize("etapa", ["collinfo", "cluster", "cdx", "warc"])
@pytest.mark.parametrize("falha", [503, "timeout", "conexao", "interrompida"])
def test_503_timeout_e_conexao_param_o_job_sem_repetir(etapa, falha):
    marcas = {"collinfo": "collinfo.json", "cluster": "cluster.idx", "cdx": "/cdx-00000.gz", "warc": ".warc.gz"}

    class Falha(SessaoCC):
        def get(self, url, **k):
            if marcas[etapa] in url:
                self.pedidos.append((url, {}))
                if falha == "timeout":
                    raise requests.ReadTimeout("x")
                if falha == "conexao":
                    raise requests.ConnectionError("x")
                if falha == "interrompida":
                    raise requests.exceptions.ChunkedEncodingError("x")
                return Resp(503)
            return super().get(url, **k)

    s = Falha()
    p, _ = plano(s)
    assert p.buscar("exemplo.com.br") is None
    assert p.parado and not p.disponivel()
    assert sum(marcas[etapa] in u for u, _ in s.pedidos) == 1
    assert marcas[etapa] in s.pedidos[-1][0]
    antes = len(s.pedidos)
    assert p.buscar("outro.com.br") is None
    with pytest.raises(fx.Parou):
        p.cli.get(fx.CC_COLLINFO)
    assert len(s.pedidos) == antes
    assert not list(p.pasta.glob("*")) if p.pasta else True


def test_redirecionamento_respeita_intervalo_e_nao_usa_api_cdx():
    class Redireciona(SessaoCC):
        def __init__(self, destino):
            super().__init__()
            self.destino = destino

        def get(self, url, **k):
            if url == fx.CC_DATA + "antigo":
                self.pedidos.append((url, {}))
                r = Resp(302)
                r.headers = {"Location": self.destino}
                return r
            return super().get(url, **k)

    s = Redireciona(fx.CC_COLLINFO)
    p, esperas = plano(s)
    assert p.cli.get(fx.CC_DATA + "antigo").status_code == 200
    assert esperas == [2.0]

    s2 = Redireciona("https://index.commoncrawl.org/CC-MAIN-2026-51-index?url=exemplo.com.br")
    p2, _ = plano(s2)
    with pytest.raises(fx.ErroCC):
        p2.cli.get(fx.CC_DATA + "antigo")
    assert len(s2.pedidos) == 1

    s3 = SessaoCC()
    p3, _ = plano(s3)
    p3.buscar("exemplo.com.br")
    assert all(u == fx.CC_COLLINFO or u.startswith(fx.CC_DATA) for u, _ in s3.pedidos)
    assert fx.Cliente(s3, pausa=0).pausa >= 2


def test_ufs_paralelas_recebem_janelas_separadas():
    class Dep:
        def cota(self):
            from geomarket.enriquecimento import cota_busca
            return cota_busca.abrir(None)

        def gravar_cota(self, c):
            pass

        def cota_cc(self):
            from geomarket.enriquecimento import cota_cc
            return cota_cc.abrir(None)

        def gravar_cota_cc(self, c):
            pass

    matriz = deposito.planejar(Dep(), "1.1", ["AC", "SP", "RJ"])
    assert [m["cc_slot"] for m in matriz] == ["0/3", "1/3", "2/3"]
    tempos = []
    for m in matriz:
        i, n = map(int, m["cc_slot"].split("/"))
        # Começam todos no mesmo instante.
        t = [1000.0]
        def dormir(s, t=t):
            t[0] += s
        cli = fx.Cliente(SessaoCC(), dormir=dormir, relogio=lambda t=t: t[0], slot=(i, n), parede=lambda t=t: t[0])
        for _ in range(3):
            cli.get(fx.CC_COLLINFO)
            tempos.append(t[0])
    tempos.sort()
    assert all(b - a >= 2.0 - 1e-6 for a, b in zip(tempos, tempos[1:]))


LD = {
    "@context": "https://schema.org",
    "@graph": [
        {"@type": "Restaurant", "name": "Pizzaria Exemplo", "servesCuisine": "Italiana", "openingHours": "Mo-Fr 11:00-23:00",
         "email": "joao.silva@gmail.com", "telephone": "+55 68 99999-1111",
         "founder": {"@type": "Person", "name": "João Silva Pereira"},
         "sameAs": ["https://instagram.com/pizzariaexemplo", "https://instagram.com/maria.oliveira"]},
        {"@type": "Person", "name": "Maria Oliveira"},
    ],
}
PESSOAL = CHEIO.replace(
    "<title>Pizzaria Exemplo</title>",
    '<title>Pizzaria Exemplo</title><meta name="author" content="Carlos Eduardo Santos">'
    + '<script type="application/ld+json">' + json.dumps(LD, ensure_ascii=False) + "</script>",
).replace(
    "</body>",
    """<p>Proprietária: Ana Paula Costa</p>
<p>João Silva Pereira atende os clientes. R$ 10,00</p>
<p>Maria Oliveira: maria@hotmail.com</p>
<p>Carlos Eduardo Santos, CPF 123.456.789-09</p>
<p>Telefone (68) 3222-1234 ou 99876-5432</p>
<p>Escreva para pessoal@exemplo.com.br</p>
<a href="mailto:joao.silva@gmail.com">E-mail</a>
<a href="tel:+5568999991111">Ligue</a>
<a href="https://instagram.com/maria.oliveira">Maria</a>
<a href="https://facebook.com/joao.silva.pereira">Facebook</a>
<a href="https://wa.me/5568988887777">WhatsApp pessoal</a>
<a href="/cardapio?email=maria@hotmail.com">Cardápio</a>
<script src="/wp-content/x.js"></script>
</body>""",
)
SENSIVEIS = [
    "João Silva Pereira", "Maria Oliveira", "Carlos Eduardo Santos", "Ana Paula Costa", "gmail", "hotmail",
    "123.456.789-09", "12345678909", "99999-1111", "3222-1234", "99876-5432", "pessoal@exemplo",
    "maria.oliveira", "joao.silva", "5568988887777", "<html", "<body", ">Maria</a>", "Maria ",
]


def conferir_privado(valor):
    s = valor if isinstance(valor, str) else json.dumps(valor, ensure_ascii=False)
    for x in SENSIVEIS:
        assert x.lower() not in s.lower(), (x, s)


@pytest.mark.parametrize("via_b", [True, False])
def test_common_crawl_guarda_so_dados_da_empresa(via_b, monkeypatch):
    s = SessaoCC()
    s.warc = warc(PESSOAL)
    p, _ = plano(s)
    htmls = {}
    emp = empresa()
    if via_b:
        b = b_sites.enriquecer_por_email(emp, rede=RedeFalsa(Recusa("HTTP 503")), htmls=htmls, plano_b=p)
        eb = json.loads(b.iloc[0]["extra"])
        conferir_privado(eb)
        assert eb["instagram"] == "https://instagram.com/pizzariaexemplo"
        assert eb["whatsapp"] == "5568999990000"
        assert eb["tecnologia"] == "WordPress"

    class IAEspia(_IAMuda):
        def pedir_json(self, prompt, *a, **k):
            from types import SimpleNamespace
            conferir_privado(prompt)
            return SimpleNamespace(estado="falhou", motivo="", dados={}, provedor="")

    # Força a passagem pela IA numa leitura isolada também.
    from geomarket.enriquecimento import privacidade_cc
    limpo, _ = privacidade_cc.preparar(PESSOAL, "https://exemplo.com.br/", next(emp.itertuples(index=False)))
    conferir_privado(limpo.replace("</html>", "").replace("<html>", "").replace("<body>", "").replace("</body>", ""))

    c, _ = c_ia.enriquecer_sites(emp, htmls, limite=1, rede=RedeFalsa(Recusa("HTTP 503")), ia=IAEspia(), plano_b=p)
    ec = json.loads(c.iloc[0]["extra"])
    conferir_privado(ec)
    assert ec["fonte_pagina"] == "common_crawl"
    assert ec["ficha"]["cardapio"]["tem"]
    assert any("Pizza" in x["n"] for x in ec["ficha"]["cardapio"]["itens"])
    assert ec.get("instagram") == "https://instagram.com/pizzariaexemplo"


def test_ia_recebe_common_crawl_sem_dados_pessoais_e_saida_e_limpa():
    class IAFalsa:
        provs = ["falsa"]

        def __init__(self):
            self.prompts = []

        def pedir_json(self, prompt, st):
            from types import SimpleNamespace
            self.prompts.append(prompt)
            st_ok = {
                "resumo": "Pizzaria de João Silva Pereira, contato joao@gmail.com ou (68) 3222-1234.",
                "produtos": [],
            }
            return SimpleNamespace(estado="ok", motivo="", dados=st_ok, provedor="falsa:x")

        def disjuntor(self):
            return False

    pagina = """<html><head><title>Pizzaria Exemplo</title></head><body>
    <p>Fundado por João Silva Pereira, servimos pizzas artesanais assadas em forno a lenha todas as noites.</p>
    <p>Contato: joao@gmail.com, CPF 123.456.789-09, telefone (68) 3222-1234.</p></body></html>"""
    s = SessaoCC()
    s.warc = warc(pagina)
    p, _ = plano(s)
    ia = IAFalsa()
    out, _ = c_ia.enriquecer_sites(empresa(), {}, limite=1, rede=RedeFalsa(Recusa("HTTP 503")), ia=ia, plano_b=p)
    assert ia.prompts
    conferir_privado(ia.prompts)
    conferir_privado(json.loads(out.iloc[0]["extra"]))


@pytest.mark.parametrize("marca", [
    {"pn": True},
    {"pn": True, "natureza": "2135"},
    {"pn": False, "natureza": "2135"},
    {"pn": False, "natureza": "2135.0"},
    {"pn": False, "natureza_juridica": "213-5"},
    {"pn": None},
])
def test_empresario_individual_nunca_passa_pelo_common_crawl(marca):
    class Espiao:
        def __init__(self):
            self.chamadas = []

        def buscar(self, dom):
            self.chamadas.append(dom)
            return fx.Captura(CHEIO, "https://exemplo.com.br/", "2026-12-10", "CC-MAIN-2026-51")

    esp = Espiao()
    emp = empresa(**marca)
    htmls = {}
    b_sites.enriquecer_por_email(emp, rede=RedeFalsa(Recusa("HTTP 503")), htmls=htmls, plano_b=esp)
    b_sites.enriquecer_por_email(emp, rede=RedeFalsa("<html><body>Oi</body></html>"), htmls=htmls, plano_b=esp)
    c_ia.enriquecer_sites(emp, {}, limite=1, rede=RedeFalsa(Recusa("HTTP 503")), ia=_IAMuda(), plano_b=esp)
    c_ia.enriquecer_sites(emp, {CNPJ: "<html><body>Oi</body></html>"}, limite=1, rede=RedeFalsa(Recusa("HTTP 503")), ia=_IAMuda(), plano_b=esp)
    assert esp.chamadas == []

    # Nem reaproveita uma captura anteriormente marcada como Common Crawl.
    fx.anotar_origem(CNPJ, fx.Captura(CHEIO, "https://exemplo.com.br/", "2026-12-10", "x"))
    out, _ = c_ia.enriquecer_sites(emp, {CNPJ: CHEIO}, limite=1, rede=RedeFalsa(Recusa("HTTP 503")), ia=_IAMuda(), plano_b=esp)
    assert out.empty or "common_crawl" not in str(out.iloc[0]["extra"])


def test_base_carrega_marca_de_pessoa_natural_para_as_duas_frentes(tmp_path):
    from geomarket.enriquecimento import privacidade_cc

    alvo = tmp_path / "v.parquet"
    comum = {"razao": "PIZZARIA", "fantasia": "PIZZARIA", "email": "a@exemplo.com.br", "email_tipo": "proprio",
             "email_contador": False, "tom": 1200401, "cnae": "5611201", "uf": "AC", "site": "https://exemplo.com.br/"}  # fmt: skip
    pd.DataFrame([
        comum | {"cnpj": "11111111000191", "pn": True, "natureza": "2135"},
        comum | {"cnpj": "22222222000191", "pn": False, "natureza": "2135"},
        comum | {"cnpj": CNPJ, "pn": False, "natureza": "2062"},
    ]).to_parquet(alvo, index=False)
    df = orquestra.carregar_amostra(alvo, "AC", ["5611201"])
    assert "11111111000191" not in set(df["cnpj"])
    bloqueio = {r.cnpj: privacidade_cc.pessoa_natural(r) for r in df.itertuples(index=False)}
    assert bloqueio == {"22222222000191": True, CNPJ: False}

    s = SessaoCC()
    p, _ = plano(s)
    import unittest.mock as mock
    ctx = orquestra.Contexto("AC", tmp_path / "enr", df[df["cnpj"] == CNPJ], {"B": 5, "C": 5}, estado.vazio(), 1_800_000_000,
                             rede=RedeFalsa(Recusa("HTTP 503")))  # fmt: skip
    with mock.patch.object(fx, "sessao", return_value=p), mock.patch.object(c_ia, "nova_ia", return_value=_IAMuda()):
        b, _ = orquestra._frente_b(ctx, orquestra.Frente("B"))
        c, _ = orquestra._frente_c(ctx, orquestra.Frente("C"))
    assert json.loads(b.iloc[0]["extra"])["fonte_pagina"] == "common_crawl"
    assert json.loads(c.iloc[0]["extra"])["fonte_pagina"] == "common_crawl"


def test_workflow_nao_publica_warc_nem_html():
    wf = (RAIZ / ".github/workflows/enriquecimento.yml").read_text()
    assert "upload-artifact" not in wf
    assert "actions/cache" not in wf
    assert all(x.strip() == "pip" for x in re.findall(r"^\s*cache:\s*(.*)$", wf, re.M))


def test_warc_e_html_ficam_so_na_memoria_e_resultado_segue_cifrado(tmp_path, monkeypatch):
    temporaria = tmp_path / "tmp"
    temporaria.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(temporaria))
    s = SessaoCC()
    t = [0.0]
    p = fx.PlanoB(3, cli=fx.Cliente(s, dormir=lambda x: t.__setitem__(0, t[0] + x), relogio=lambda: t[0]), relogio=lambda: t[0])
    emp = empresa()
    htmls, marcas = {}, []
    b = b_sites.enriquecer_por_email(emp, rede=RedeFalsa(Recusa("HTTP 503")), htmls=htmls, marcas=marcas, plano_b=p)
    c, _ = c_ia.enriquecer_sites(emp, htmls, limite=1, marcas=marcas, rede=RedeFalsa(Recusa("HTTP 503")), ia=_IAMuda(), plano_b=p)
    assert len(b) == 1 and len(c) == 1
    assert not [x for x in temporaria.rglob("*") if x.is_file()]

    enriq = tmp_path / "enriquecimento"
    parte = orquestra.Parte(enriq, "AC")
    parte.somar(b, [])
    parte.somar(c, marcas)

    class Rel:
        def __init__(self):
            self.corpos = {}
        def enviar(self, nome, caminho):
            self.corpos[nome] = Path(caminho).read_bytes()

    rel = Rel()
    chave = bytes(range(32))
    assert deposito.Deposito(rel, chave).enviar_parte(enriq, "1.1", "AC")
    p.fechar()
    assert list(temporaria.iterdir()) == []
    assert len(rel.corpos) == 1
    nome, corpo = next(iter(rel.corpos.items()))
    assert nome.endswith(".aes") and b"Pizza" not in corpo and b"<html" not in corpo
    import io
    with zipfile.ZipFile(io.BytesIO(de_privado.decifrar_bytes(corpo, chave, f"enriquecimento/{nome}"))) as z:
        assert set(z.namelist()) <= {"dados.parquet", "estado.parquet", "empresas.parquet", "uso.json"}
        dados = pd.read_parquet(io.BytesIO(z.read("dados.parquet")))
    gravado = str(esquema.normalizar(dados).to_dict())
    assert "Pizza sabor" in gravado
    assert "<html" not in gravado and "WARC/" not in gravado and "<body" not in gravado
    for arq in enriq.rglob("*"):
        if arq.is_file():
            assert arq.suffix not in (".html", ".htm", ".warc", ".gz")


@pytest.mark.parametrize("campo", ["fantasia", "razao", "cnae"])
def test_frente_c_ignora_campos_vazios_nan(campo):
    from types import SimpleNamespace

    class IAVazia(_IAMuda):
        def pedir_json(self, *a, **k):
            return SimpleNamespace(estado="falhou", motivo="", dados={}, provedor="")

    df = empresa(**{campo: float("nan")})
    out, _ = c_ia.enriquecer_sites(df, {CNPJ: CHEIO}, limite=1, rede=RedeFalsa(CHEIO), ia=IAVazia(), plano_b=None)
    assert len(out) == 1
    assert json.loads(out.iloc[0]["extra"])["ficha"]["cardapio"]["tem"]
