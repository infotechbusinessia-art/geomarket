"""Envio dos resultados ao admin e retorno das correções. O Worker é falso; o lote é o mesmo que o teste da API recebe."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
import pytest
import requests
from test_robos import AGORA, CHAVE, ReleaseFalsa, linha, rodar, sem_rede  # noqa: F401  (sem_rede é fixture)

from geomarket.enriquecimento import deposito, envio, esquema, estado

LOTE = Path(__file__).resolve().parents[2] / "fixtures" / "robos" / "lote.json"
CNPJ, OUTRO = "20000036000182", "12ABC34501DE35"


class Worker:
    """Responde como /api/robos e guarda o que recebeu."""

    def __init__(self, correcoes=(), pedidos=(), status=200):
        self.correcoes, self.pedidos, self.status, self.lotes, self.execucoes = list(correcoes), list(pedidos), status, [], []

    def _r(self, corpo, status=200):
        r = requests.Response()
        r.status_code, r._content = status, json.dumps(corpo).encode()
        return r

    def get(self, url, headers=None, timeout=None):
        assert headers["Authorization"] == "Bearer t"
        if url.endswith("/optout"):
            return self._r({"cnpjs": []})
        return self._r({"correcoes": [{"cnpj": c, "subtipo": s} for c, s in self.correcoes], "pedidos": [{"cnpj": c, "uf": u} for c, u in self.pedidos]})

    def post(self, url, json=None, headers=None, timeout=None):
        if url.endswith("/enriquecimento"):
            if self.status == 200:
                self.lotes.append(json)
            return self._r({"gravadas": len(json["empresas"]), "recusadas": []}, self.status)
        if url.endswith("/execucao"):
            self.execucoes.append(json)
        return self._r({"ok": True})


@pytest.fixture
def worker(monkeypatch, sem_rede):  # noqa: F811
    def ligar(**k):
        w = Worker(**k)
        monkeypatch.setenv("GEOMARKET_API_URL", "https://w.teste")
        monkeypatch.setenv("ROBO_TOKEN", "t")
        monkeypatch.setattr(requests, "get", w.get)
        monkeypatch.setattr(requests, "post", w.post)
        return w

    return ligar


def empresas(*cnpjs, n=0):
    lista = cnpjs or [f"{i:014d}" for i in range(n)]
    return pd.DataFrame([{"cnpj": c, "versao": "2026-11", "linha": 1 + i, "uf": "SP", "municipio": 3509502, "cnae": "5611201", "fantasia": None, "razao": "PIZZARIA BELLA LTDA"} for i, c in enumerate(lista)])


FICHA = {
    "ficha": {"v": 2, "cardapio": {"tem": True, "url": "https://bella.com.br/cardapio", "tipo": "html", "qtd": 3, "itens": [{"n": "Pizza margherita", "p": 49.9}, {"n": "Pizza calabresa", "p": 45}, {"n": "Suco"}]},
              "preco": {"min": 45, "mediana": 47.45, "max": 49.9, "faixa": "$$"}, "resumo": "Pizzas de forno a lenha.", "diferenciais": ["entrega"], "origem": {"cardapio": "html"}},
    "cozinha": "italiana", "instagram": "https://instagram.com/bella", "whatsapp": "11987654321", "nota": 4.4, "avaliacoes": 120, "nota_url": "https://exemplo.com/bella", "nota_fonte": "tavily",
}  # fmt: skip


def cenario():
    base = esquema.normalizar(pd.DataFrame([linha(CNPJ, site="https://bella.com.br", cardapio=True, extra=json.dumps(FICHA))]))
    m = estado.marca
    est = estado.normalizar([
        m(CNPJ, "A", "nao_achou", "", "ceis+cnep", 1_790_000_000), m(CNPJ, "B", "achou", "", "site", 1_790_000_000),
        m(CNPJ, "C", "achou", "", "gemini", 1_790_000_010), m(CNPJ, "D", "achou", "", "tavily", 1_790_000_020),
        m(OUTRO, "A", "erro", "lista de sanções fora do ar", "", 1_790_000_000), m(OUTRO, "B", "nao_achou", "domínio não existe", "", 1_790_000_000),
    ])  # fmt: skip
    return empresas(CNPJ, OUTRO), base, est


def test_o_lote_e_o_mesmo_que_a_api_testa():
    feito = {"versao": "2026-11", "empresas": envio.montar(*cenario())}
    assert json.loads(json.dumps(feito)) == json.loads(LOTE.read_text(encoding="utf-8"))


def test_nao_verificado_nunca_vira_sem_sancao_e_contato_nao_sai():
    a, b = envio.montar(*cenario())
    assert (a["sancao"], a["divida"], b["sancao"], b["divida"]) == (False, None, None, None)
    assert a["subtipo"]["id"] == b["subtipo"]["id"] == 2 and a["cardapio_itens"] == 3 and a["preco_faixa"] == 2
    assert "whatsapp" not in json.dumps([a, b]) and "98765" not in json.dumps([a, b])
    assert [f["frente"] for f in b["frentes"]] == ["A", "B"] and b["frentes"][1]["motivo"] == "domínio não existe"


def test_coluna_vazia_do_parquet_nao_vira_nan_no_json(tmp_path):
    emp, _, est = cenario()
    esquema.normalizar(pd.DataFrame([linha(CNPJ)])).to_parquet(tmp_path / "x.parquet")
    for e in envio.montar(emp, esquema.normalizar(pd.read_parquet(tmp_path / "x.parquet")), est):
        json.dumps(e, allow_nan=False)


def test_lotes_respeitam_quantidade_e_tamanho():
    assert [len(x) for x in envio.lotes([{"a": 1}] * 120)] == [50, 50, 20]
    grandes = envio.lotes([{"a": "x" * 50_000}] * 7)
    assert [len(x) for x in grandes] == [3, 3, 1] and all(len(json.dumps(x)) < 200_000 for x in grandes)


def test_do_robo_ao_admin(tmp_path, worker, monkeypatch):
    monkeypatch.setattr(envio, "vistas", lambda c, *a: ORIGINAL(c.assign(linha=range(len(c))), *a))
    w = worker(pedidos=[("SP00000900010" + "9", "SP")])
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    dados, _ = rodar(tmp_path, "SP")
    assert [(e["uf"], e["estado"]) for e in w.execucoes] == [("SP", "rodando"), ("SP", "ok")]
    # O pedido do admin passa na frente da fila de sites.
    vistas = pd.read_parquet(dados / "enriquecimento" / "partes" / "SP" / "empresas.parquet")
    assert "SP000009000109" in set(vistas["cnpj"]) and len(vistas) == 4
    assert "SP000000000100" not in set(vistas["cnpj"])  # pessoa natural nunca entra
    dep.enviar_parte(dados / "enriquecimento", "9.1", "SP")
    r = dep.juntar("9.1")
    assert r["admin"] == {"enviadas": 4, "recusadas": 0, "na_fila": 0} and "admin-fila.parquet.aes" not in rel.corpos
    (lote,) = w.lotes
    assert lote["versao"] == "2026-11" and all(e["pn"] is False and e["municipio"] == 3550308 for e in lote["empresas"])


ORIGINAL = envio.vistas


def test_worker_fora_do_ar_guarda_a_fila_cifrada_e_a_proxima_execucao_manda(worker, monkeypatch):
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    emp, base, est = cenario()
    w = worker(status=503)
    r = dep._mandar_ao_admin([emp], base, est)
    assert r == {"enviadas": 0, "recusadas": 0, "parou": "HTTP 503", "na_fila": 2}
    assert b"PIZZARIA" not in rel.corpos["admin-fila.parquet.aes"]
    w.status = 200
    assert dep._mandar_ao_admin([], base, est)["enviadas"] == 2 and "admin-fila.parquet.aes" not in rel.corpos
    # Sem Worker configurado não acumula nada, e arquivo ruim não derruba o job.
    monkeypatch.delenv("ROBO_TOKEN")
    dep._mandar_ao_admin([emp], base, est)
    assert not rel.corpos
    rel.corpos["admin-fila.parquet.aes"] = b"lixo" * 20
    assert "parou" in dep._mandar_ao_admin([emp], base, est)


def test_teto_por_execucao(worker, monkeypatch):
    w = worker()
    monkeypatch.setattr(envio, "MAX_POR_EXECUCAO", 70)
    emp = empresas(n=100)
    est = estado.normalizar([estado.marca(c, "B", "nao_achou", "x", "", 1_790_000_000) for c in emp["cnpj"]])
    resto, r = envio.enviar(emp, esquema.vazio(), est)
    assert r["enviadas"] == 70 and len(resto) == 30 and [len(x["empresas"]) for x in w.lotes] == [50, 20]


def test_correcao_do_admin_vence_e_pode_ser_desfeita(worker):
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    site = json.dumps({"subtipo": {"id": 2, "c": 85, "o": "site"}})
    dep._trocar_atual(esquema.normalizar(pd.DataFrame([linha(CNPJ, extra=site), linha("11222333000181", extra=site)])))

    def tipo(c):
        extra = dep.atual().set_index("cnpj").loc[c, "extra"]
        return json.loads(extra).get("subtipo") if isinstance(extra, str) else None

    w = worker(correcoes=[(CNPJ, 3), (OUTRO, 0)])
    # Vale mesmo sem nenhuma parte nova, e também para quem ainda não tinha linha.
    assert dep.juntar("1.1")["corrigidas"] == 2
    assert tipo(CNPJ) == {"id": 3, "c": 100, "o": "admin"} and tipo(OUTRO)["id"] == 0 and tipo("11222333000181")["id"] == 2
    assert dep.juntar("1.2")["corrigidas"] == 0
    # O robô relê o site com o Worker fora do ar: a correção continua.
    novo = esquema.mesclar_linhas(dep.atual(), esquema.normalizar(pd.DataFrame([linha(CNPJ, extra=site)])))
    assert json.loads(novo.set_index("cnpj").loc[CNPJ, "extra"])["subtipo"]["o"] == "admin"
    w.correcoes = []
    assert dep.juntar("1.3")["corrigidas"] == 2 and tipo(CNPJ) is None


def test_sem_resposta_das_pendencias_nada_e_desfeito(monkeypatch, worker):
    worker()
    monkeypatch.setattr(requests, "get", lambda *a, **k: (_ for _ in ()).throw(requests.ConnectionError()))
    assert envio.pendencias() is None
    base = esquema.normalizar(pd.DataFrame([linha(CNPJ, extra=json.dumps({"subtipo": {"id": 3, "c": 100, "o": "admin"}}))]))
    assert envio.aplicar_correcoes(base, None) == (base, 0)


def test_uf_com_pedido_entra_no_rodizio():
    pend = {"pedidos": {"a": "MG", "b": "MG", "c": "SP", "d": "BA"}}
    assert envio.ufs_com_pedidos(["SP", "RJ", "AC"], pend) == ["SP", "RJ", "MG"]
    assert envio.ufs_com_pedidos(["SP", "RJ", "AC"], None) == ["SP", "RJ", "AC"]
