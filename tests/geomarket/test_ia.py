"""IA que nunca derruba o robô. Relógio e rede falsos: nenhuma chamada real, nenhuma espera real."""

from __future__ import annotations

import json

import pandas as pd
import pytest
import requests

from geomarket.enriquecimento import a_lote, b_sites, c_ia, d_reputacao, esquema, estado, ia, orquestra, rede

GEM, GROQ = "googleapis.com", "api.groq.com"
OK = {"cozinha": "brasileira"}


class R:
    def __init__(self, status=200, corpo=None, headers=None):
        self.status_code, self.headers, self._corpo = status, headers or {}, corpo
        self.text = json.dumps(corpo)
        self.ok = status < 400

    def json(self):
        if self._corpo is None:
            raise ValueError("sem corpo")
        return self._corpo


def gem(texto):
    return R(200, {"candidates": [{"content": {"parts": [{"text": texto}]}}]})


def groq(texto):
    return R(200, {"choices": [{"message": {"content": texto}}]})


class Mundo:
    """`respostas[provedor]`: lista consumida em ordem (a última se repete) de R ou exceção."""

    def __init__(self, gemini, groq_, custo=1.0):
        self.t, self.custo, self.dormidas, self.chamadas = 0.0, custo, [], []
        self.fila = {GEM: list(gemini), GROQ: list(groq_)}
        self.headers: dict = {}

    def post(self, url, *, json, timeout, headers):  # noqa: A002
        dono = GEM if GEM in url else GROQ
        self.chamadas.append((dono, json, timeout, url))
        self.t += self.custo
        r = self.fila[dono].pop(0) if len(self.fila[dono]) > 1 else self.fila[dono][0]
        if isinstance(r, Exception):
            raise r
        return r

    def dormir(self, s):
        self.dormidas.append(s)
        self.t += s

    def n(self, dono):
        return sum(c[0] == dono for c in self.chamadas)

    def ia(self, **k):
        return ia.IA({"gemini": lambda c: ["g-1", "g-2"], "groq": lambda c: ["q-1", "q-2"]},
                     sessao=self, relogio=lambda: self.t, dormir=self.dormir, **k)  # fmt: skip


@pytest.fixture(autouse=True)
def chaves(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "g-chave-secreta")
    monkeypatch.setenv("GROQ_API_KEY", "q-chave-secreta")
    for v in ("IA_ORCAMENTO_S", "IA_MAX_GEMINI", "IA_MAX_GROQ"):
        monkeypatch.delenv(v, raising=False)


def test_ok_no_primeiro_provedor_com_tempo_curto():
    m = Mundo([gem(json.dumps(OK))], [groq("{}")])
    r = m.ia().pedir_json("x")
    assert (r.estado, r.dados, r.provedor) == ("ok", OK, "gemini:g-1")
    assert m.n(GROQ) == 0 and m.chamadas[0][2] == (5.0, 20.0)


@pytest.mark.parametrize("falha", [requests.Timeout("lento"), requests.ConnectionError("caiu"), R(429, {}), R(503, {}), gem("isto não é json"), gem(""), R(200, {"candidates": []}), R(200, None), R(200, [1])])  # fmt: skip
def test_gemini_falha_uma_vez_e_groq_responde(falha):
    m = Mundo([falha], [groq(json.dumps(OK))])
    r = m.ia().pedir_json("x")
    assert (r.estado, r.dados) == ("ok", OK) and (m.n(GEM), m.n(GROQ)) == (1, 1) and not m.dormidas


@pytest.mark.parametrize("falha", [requests.Timeout("lento"), R(429, {}), R(500, {}), R(503, {})])
def test_disjuntor_abre_testa_uma_vez_e_desliga(falha):
    m = Mundo([falha], [groq(json.dumps(OK))])
    i = m.ia()
    for _ in range(5):
        assert i.pedir_json("x").estado == "ok"
    assert m.n(GEM) == 3  # abriu na terceira
    m.t += 121
    i.pedir_json("x")
    assert m.n(GEM) == 4  # um teste só
    m.t += 1000
    i.pedir_json("x")
    assert m.n(GEM) == 4 and "falhas repetidas" in i.provs[0].desligado
    assert i.disjuntor() == "gemini: desligado após falhas repetidas"


def test_disjuntor_fecha_se_o_teste_der_certo():
    m = Mundo([R(503, {}), R(503, {}), R(503, {}), gem("{}")], [groq("{}")])
    i = m.ia()
    assert i.disjuntor() == ""
    for _ in range(3):
        i.pedir_json("x")
    m.t += 121
    assert i.pedir_json("x").provedor == "gemini:g-1"
    assert i.pedir_json("x").provedor == "gemini:g-1"
    assert i.disjuntor() == "gemini: pausou e voltou"


def test_json_invalido_nao_abre_o_disjuntor():
    m = Mundo([gem("nada")], [groq("nada")])
    i = m.ia()
    for _ in range(5):
        assert i.pedir_json("x").estado == "falhou"
    assert m.n(GEM) == 5 and m.n(GROQ) == 5


def test_429_com_espera_curta_usa_o_outro_e_so_dorme_se_faltar_opcao():
    m = Mundo([R(429, {}, {"Retry-After": "20"}), gem(json.dumps(OK))], [groq(json.dumps(OK)), R(401, {})])
    i = m.ia()
    assert i.pedir_json("x").provedor.startswith("groq") and not m.dormidas
    assert i.pedir_json("x").estado == "falhou"  # Groq perdeu a chave; Gemini ainda em pausa
    assert i.pedir_json("x").provedor == "gemini:g-1"
    assert len(m.dormidas) == 1 and 0 < m.dormidas[0] <= 20


@pytest.mark.parametrize("r", [R(429, {}, {"retry-after": "3600"}), R(429, {"error": {"details": [{"retryDelay": "47s"}]}}), R(429, {}, {"retry-after": "Fri, 01 Jan 2100 00:00:00 GMT"})])  # fmt: skip
def test_429_com_espera_longa_desiste_do_provedor(r):
    m = Mundo([r], [groq("{}")])
    i = m.ia()
    i.pedir_json("x")
    m.t += 5000
    i.resta_s = 100
    i.pedir_json("x")
    assert m.n(GEM) == 1 and not m.dormidas


@pytest.mark.parametrize("r", [R(401, {}), R(403, {}), R(400, {"error": {"message": "API key not valid"}})])
def test_chave_recusada_desliga_sem_insistir_e_sem_vazar(r, capsys):
    m = Mundo([r], [groq("{}")])
    i = m.ia()
    for _ in range(3):
        i.pedir_json("x")
    assert m.n(GEM) == 1 and "secreta" not in capsys.readouterr().out


def test_modelo_inexistente_e_descartado():
    m = Mundo([R(404, {}), gem("{}")], [groq("{}")])
    i = m.ia()
    assert i.pedir_json("x").provedor == "groq:q-1"
    assert i.pedir_json("x").provedor == "gemini:g-2"
    m = Mundo([R(404, {})], [R(400, {"error": {"code": "model_decommissioned"}})])
    i = m.ia()
    assert [i.pedir_json("x").estado for _ in range(4)] == ["falhou", "falhou", "pulada", "pulada"]


def test_modelo_que_recusa_modo_json_tenta_sem_ele():
    m = Mundo([R(400, {"error": "responseMimeType unsupported"}), gem("{}")], [groq("{}")])
    i = m.ia()
    assert i.pedir_json("x").provedor == "gemini:g-1"
    assert "responseMimeType" not in m.chamadas[1][1]["generationConfig"]
    i.pedir_json("x")
    assert m.n(GEM) == 3


def test_sem_chave_pula_sem_rede(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY")
    monkeypatch.delenv("GROQ_API_KEY")
    m = Mundo([gem("{}")], [groq("{}")])
    assert m.ia().pedir_json("x").estado == "pulada" and not m.chamadas


@pytest.mark.parametrize("var", ["IA_ORCAMENTO_S", "IA_MAX"])
def test_orcamento_zerado_pula_sem_rede(monkeypatch, var):
    for v in [var] if var != "IA_MAX" else ["IA_MAX_GEMINI", "IA_MAX_GROQ"]:
        monkeypatch.setenv(v, "0")
    m = Mundo([gem("{}")], [groq("{}")])
    i = m.ia()
    r = i.pedir_json("x")
    assert r.estado == "pulada" and "orçamento" in r.motivo and not m.chamadas and not i.disponivel()


def test_orcamento_de_chamadas_e_de_tempo():
    m = Mundo([gem("{}")], [groq("{}")])
    i = m.ia()
    r = [i.pedir_json("x") for _ in range(25)]
    assert (m.n(GEM), m.n(GROQ)) == (12, 8) and [x.estado for x in r[-6:]] == ["ok"] + ["pulada"] * 5
    # Pior caso: tudo lento e fora do ar. O tempo total fica perto dos 6 minutos.
    m = Mundo([gem("ruim")], [groq("ruim")], custo=25)
    i = m.ia()
    for _ in range(50):
        i.pedir_json("x")
    assert m.t <= ia.ORCAMENTO_S + 25


def test_orcamento_dividido_entre_ufs():
    assert ia.repartir(3) == [{"gemini": 12, "groq": 8}] * 3 and ia.repartir(1) == [{"gemini": 12, "groq": 8}]
    todas = ia.repartir(27)
    assert sum(x["gemini"] for x in todas) == 36 and sum(x["groq"] for x in todas) == 24
    i = Mundo([gem("{}")], [groq("{}")]).ia(partes=2)
    assert [p.restantes for p in i.provs] == [6, 4] and i.resta_s == 180


# A execução inteira, com a IA e a busca em cada tipo de pane.
CENARIOS = {
    "tempo esgotado": (requests.Timeout("lento"), requests.Timeout("lento")),
    "429 sem prazo": (R(429, {}), R(429, {})),
    "429 com prazo curto": (R(429, {}, {"retry-after": "2"}), R(429, {}, {"retry-after": "2"})),
    "429 com prazo longo": (R(429, {}, {"retry-after": "999"}), R(429, {}, {"retry-after": "999"})),
    "503": (R(503, {}), R(503, {})),
    "json inválido": (gem("oi"), groq("oi")),
    "vazia": (gem(""), groq("")),
    "chave recusada": (R(401, {}), R(403, {})),
    "erro inesperado": (RuntimeError("?"), RuntimeError("?")),
}


@pytest.mark.parametrize("nome", CENARIOS)
def test_a_e_b_ficam_salvos_em_qualquer_pane(tmp_path, monkeypatch, nome):
    m = Mundo([CENARIOS[nome][0]], [CENARIOS[nome][1]])
    pagina = "<html><body>Restaurante com almoço executivo, massas e sobremesas da casa</body></html>"

    def b(emp, *, limite, htmls=None, marcas=None, **k):
        htmls.update({c: pagina for c in emp["cnpj"]})
        marcas += [estado.marca(c, "B", "achou", "", "site") for c in emp["cnpj"]]
        return esquema.normalizar(pd.DataFrame([{"cnpj": c, "site": "https://a.com.br", "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None} for c in emp["cnpj"]]))  # fmt: skip

    monkeypatch.setattr(b_sites, "enriquecer_por_email", b)
    monkeypatch.setattr(orquestra, "Rede", lambda: rede.Rede(resolver=lambda *a: []))
    monkeypatch.setattr(a_lote, "_cnpjs_transparencia", lambda *a: set())
    monkeypatch.setattr(c_ia, "nova_ia", lambda sessao=None, partes=1: m.ia(partes=partes))
    # Frente D: as mesmas panes na busca com IA.
    for v in ("TAVILY_API_KEY", "SCRAPE_GOOGLE_MAPS", "SCRAPE_RECLAME_AQUI", "SCRAPE_INSTAGRAM", "INSTAGRAM_GRAPH_TOKEN", "GEOMARKET_API_URL"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv("D_AUTOTESTE", "false")
    monkeypatch.setattr(d_reputacao, "_sessao", lambda: m)
    monkeypatch.setattr(d_reputacao, "PAUSA_GROUNDING", 0)
    monkeypatch.setattr(d_reputacao, "_MODELOS_SEM_COTA", set())
    monkeypatch.setattr(d_reputacao, "modelo_compound", lambda chave="": "groq/compound")
    monkeypatch.setattr(c_ia, "modelos_gemini", lambda chave="": ["g-1", "g-2", "g-3"])

    alvo = tmp_path / "v.parquet"
    pd.DataFrame([{"cnpj": f"{i:014d}", "razao": f"EMPRESA {i}", "fantasia": None, "email": f"a@loja{i}.com.br", "email_tipo": "proprio", "tom": 1, "cnae": "5611201", "uf": "SP", "pn": False} for i in range(1, 9)]).to_parquet(alvo)  # fmt: skip
    r = orquestra.rodar(tmp_path, uf="SP", vendaveis=alvo, limite_c=8)
    assert r["A"]["estado"] == r["B"]["estado"] == r["C"]["estado"] == "ok"
    salvo = pd.read_parquet(tmp_path / "enriquecimento" / "partes" / "SP" / "dados.parquet")
    assert len(salvo) == 8 and salvo["site"].notna().all()
    e = estado.ler(tmp_path / "enriquecimento" / "estado.parquet")
    assert set(e[e["frente"] == "C"]["estado"]) <= {"pendente", "erro"}  # nenhuma dada como pronta
    assert len(m.chamadas) <= 40


def test_fonte_de_reputacao_para_na_terceira_falha():
    g = d_reputacao.GuardaFonte()
    for status, bloqueio in ((None, "Timeout"), (503, "http_503"), (200, None), (None, "Timeout"), (500, "http_500")):
        g.registrar("tavily", status=status, bloqueio=bloqueio)
    assert g.ok("tavily")
    g.registrar("tavily", status=None, bloqueio="Timeout")
    assert not g.ok("tavily")


def test_orcamento_de_tempo_da_frente_d(monkeypatch):
    monkeypatch.setenv("TAVILY_API_KEY", "tvly-x")
    monkeypatch.setenv("D_GROQ_COMPOUND", "false")
    monkeypatch.setattr(d_reputacao, "ORCAMENTO_S", 0)
    marcas: list = []
    df, st = d_reputacao.enriquecer(pd.DataFrame([{"cnpj": "1", "razao": "X", "municipio_nome": "Y"}]), pular_autoteste=True, marcas=marcas)
    assert df.empty and st["tempo_esgotado"] and not marcas
