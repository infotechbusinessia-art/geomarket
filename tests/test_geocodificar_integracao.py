"""main() de ponta a ponta com falsos que copiam as interfaces reais de Release e Deposito."""

from __future__ import annotations

import hashlib
import inspect
import io
import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
import requests

from geomarket import publicar
from geomarket.enriquecimento import de_privado, deposito, esquema
from geomarket.enriquecimento import geocodificar as g

CHAVE = bytes(range(32))
REPO = "dono/geomarket-dados"
API = "https://api.exemplo.test"


class Armazem:
    def __init__(self):
        self.releases: dict[str, dict[str, bytes]] = {}
        self.privado = True


class ReleaseFalsa:
    """Expõe apenas o que publicar.Release expõe; arquivos só existe depois de abrir()."""

    __slots__ = ("repo", "etiqueta", "arquivos", "_a")

    def __init__(self, repo: str, token: str, etiqueta: str):
        if repo != REPO or token != "token-dados":
            raise SystemExit("acesso inválido")
        self.repo, self.etiqueta = repo, etiqueta
        self._a = AMBIENTE[0].armazem

    def exigir_privado(self) -> None:
        if not self._a.privado:
            raise SystemExit("repositório público")

    def abrir(self, criar: bool) -> bool:
        if self.etiqueta not in self._a.releases:
            if not criar:
                return False
            self._a.releases[self.etiqueta] = {}
        self.arquivos = {n: {"name": n} for n in self._a.releases[self.etiqueta]}
        return True

    def enviar(self, nome: str, caminho: Path) -> str:
        if not hasattr(self, "arquivos"):
            raise AttributeError("Release não aberta")
        corpo = caminho.read_bytes()
        self._a.releases[self.etiqueta][nome] = corpo
        # Como a Release real, não atualiza self.arquivos após o envio.
        return hashlib.sha256(corpo).hexdigest()

    def trazer(self, nome: str, destino: Path) -> None:
        if nome not in self.arquivos:
            raise KeyError(nome)
        destino.write_bytes(self._a.releases[self.etiqueta][nome])

    def apagar(self, nome: str) -> None:
        self.arquivos.pop(nome)
        del self._a.releases[self.etiqueta][nome]

    def renomear(self, de: str, para: str) -> None:
        assert para not in self._a.releases[self.etiqueta]
        self.arquivos[para] = self.arquivos.pop(de)
        dados = self._a.releases[self.etiqueta]
        dados[para] = dados.pop(de)


class DepositoFalso:
    """Mesmos métodos de Deposito, delegando a implementação ao armazenamento em memória."""

    __slots__ = ("r", "_chave")

    def __init__(self, release, chave: bytes | None = None):
        self.r = release
        self._chave = chave

    @property
    def chave(self) -> bytes:
        if self._chave is None:
            self._chave = de_privado.chave_de_env()
        return self._chave

    def _ler(self, nome: str) -> bytes:
        p = AMBIENTE[0].tmp / "leitura"
        self.r.trazer(nome, p)
        return p.read_bytes()

    def _gravar(self, nome: str, corpo: bytes) -> None:
        p = AMBIENTE[0].tmp / "gravacao"
        p.write_bytes(corpo)
        self.r.enviar(nome, p)

    def _abrir(self, nome: str, contexto: str) -> bytes:
        try:
            return de_privado.decifrar_bytes(self._ler(nome), self.chave, contexto)
        except SystemExit:
            raise
        except Exception as e:
            raise SystemExit(f"{nome} existe, mas não abriu ({type(e).__name__}).") from None

    def atual(self) -> pd.DataFrame | None:
        if "atual.parquet.aes" not in self.r.arquivos:
            return None
        return esquema.normalizar(pd.read_parquet(io.BytesIO(self._abrir("atual.parquet.aes", "enriquecimento/atual.parquet"))))


class Resposta:
    def __init__(self, status: int, corpo):
        self.status_code = status
        self._corpo = corpo

    def json(self):
        return self._corpo


class Ambiente:
    def __init__(self, tmp: Path):
        self.tmp = tmp
        self.armazem = Armazem()
        self.consultas: list[dict] = []
        self.posts: list[dict] = []
        self.status_nominatim = 200
        self.status_api = 200


AMBIENTE: list[Ambiente] = []


def empresa(i: int, **k) -> dict:
    return {
        "cnpj": f"{i:08d}000191",
        "pn": "0",
        "municipio": "64",
        "bairro": "Centro",
        "logradouro": f"Rua Ficticia {i}",
        "numero": str(100 + i),
        "cep": "69900000",
        "nivel": "4",
        "score": "10",
    } | k


def gravar_base(empresas: list[dict]) -> dict[str, bytes]:
    partes, off = [], [0]
    for b in range(0, len(empresas), 2):
        linhas = []
        for e in empresas[b : b + 2]:
            c = [""] * 29
            c[0], c[3] = e["cnpj"], "5611201"
            c[8], c[9], c[10], c[11] = "1", "1", e["pn"], e["municipio"]
            c[12], c[13], c[14], c[15] = e["bairro"], e["logradouro"], e["numero"], e["cep"]
            c[25], c[26] = e["nivel"], e["score"]
            linhas.append("\t".join(c))
        partes.append(de_privado.cifrar_bytes("\n".join(linhas).encode(), CHAVE, f"2026-11/AC/{b // 2}"))
        off.append(off[-1] + len(partes[-1]))
    indice = de_privado.cifrar_bytes(np.array(off, "<u4").tobytes(), CHAVE, "2026-11/AC/indice")
    return {"privado-AC.bin": b"".join(partes), "privado-AC.indice": indice, "manifesto.json": b"{}"}


def parquet(df: pd.DataFrame, contexto: str) -> bytes:
    b = io.BytesIO()
    df.to_parquet(b, index=False)
    return de_privado.cifrar_bytes(b.getvalue(), CHAVE, contexto)


@pytest.fixture
def amb(tmp_path, monkeypatch):
    a = Ambiente(tmp_path)
    AMBIENTE[:] = [a]
    # _municipios lê a referência do projeto; substitui por uma fixa.
    monkeypatch.setattr(g, "_municipios", lambda: {64: "Rio Branco", 1200401: "Rio Branco"})

    dados = [
        empresa(1, score="90"),
        empresa(2, score="1"),
        empresa(3, score="80"),
        empresa(4, pn="1", logradouro="", numero="", cep="", score="100"),
        empresa(5, nivel="1", score="100"),
    ]
    a.armazem.releases["dados-2026-11"] = gravar_base(dados)
    a.armazem.releases["enriquecimento"] = {
        "atual.parquet.aes": parquet(esquema.normalizar(pd.DataFrame([{"cnpj": dados[1]["cnpj"], "site": "https://empresa.exemplo.test", "sancao": False, "divida": False,
                                      "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None}])), "enriquecimento/atual.parquet")
    }
    for k, v in {
        "GEOMARKET_REPO_DADOS": REPO,
        "DADOS_TOKEN": "token-dados",
        "GEOMARKET_DATA_KEY": CHAVE.hex(),
        "GEOMARKET_API_URL": API + "/",
        "ROBO_TOKEN": "token-robo-teste",
        "GEOMARKET_MES": "2026-11",
    }.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("GEOMARKET_VERSAO", raising=False)
    monkeypatch.delenv("GITHUB_DATA_TOKEN", raising=False)

    monkeypatch.setattr(publicar, "Release", ReleaseFalsa)
    monkeypatch.setattr(deposito, "Deposito", DepositoFalso)
    monkeypatch.setattr(g, "Deposito", DepositoFalso)

    def sem_rede(*args, **kwargs):
        raise AssertionError("o teste tentou acessar a rede")

    monkeypatch.setattr(requests.Session, "request", sem_rede)

    def nominatim(self, url, params=None, **kwargs):
        assert url == g.NOMINATIM_URL
        a.consultas.append(dict(params))
        if a.status_nominatim != 200:
            return Resposta(a.status_nominatim, {})
        if "FICTICIA 3" in params.get("street", ""):
            return Resposta(200, [])
        return Resposta(200, [{"lat": "-9.974712", "lon": "-67.824321", "addresstype": "house",
                               "display_name": "Endereco secreto de teste", "address": {"house_number": "1"}}])

    monkeypatch.setattr(requests.Session, "get", nominatim)

    def post(url, headers=None, json=None, **kwargs):
        a.posts.append({"url": url, "headers": headers, "json": json})
        if url == API + "/api/robos/geo":
            return Resposta(a.status_api, {"ok": True, "gravados": len(json["itens"])} if a.status_api == 200 else {"erro": "x"})
        assert url == API + "/api/robos/progresso"
        return Resposta(200, {"ok": True})

    monkeypatch.setattr(requests, "post", post)
    esperas: list[float] = []
    monkeypatch.setitem(g.geocodificar_lote.__kwdefaults__, "dormir", lambda s: esperas.append(s))
    a.esperas = esperas
    yield a
    AMBIENTE.clear()


def ler(a: Ambiente, nome: str, contexto: str):
    raw = de_privado.decifrar_bytes(a.armazem.releases["enriquecimento"][nome], CHAVE, contexto)
    return json.loads(raw) if nome.endswith(".json.aes") else pd.read_parquet(io.BytesIO(raw))


def ultimo_resumo(capsys) -> dict:
    return json.loads(capsys.readouterr().out.strip().splitlines()[-1])


def _assinatura(f) -> list[tuple]:
    return [(p.name, p.kind, p.default) for p in inspect.signature(f).parameters.values()]


@pytest.mark.parametrize(
    "real,falso",
    [(publicar.Release, ReleaseFalsa), (deposito.Deposito, DepositoFalso)],
)
def test_falsos_copiam_as_interfaces_reais(real, falso):
    for nome in vars(falso):
        if nome.startswith("__") or nome == "_a":
            continue
        if isinstance(vars(falso)[nome], object) and not callable(getattr(falso, nome, None)) and not isinstance(vars(falso)[nome], property):
            # Atributos de instância, definidos no construtor ou em abrir().
            fonte = inspect.getsource(real)
            assert f"self.{nome}" in fonte, f"{real.__name__} não tem {nome}"
            continue
        assert hasattr(real, nome), f"{real.__name__} não tem {nome}"
        r, f = getattr(real, nome), getattr(falso, nome)
        if callable(r):
            assert _assinatura(r) == _assinatura(f), f"{real.__name__}.{nome}"


def test_main_le_grava_cifrado_envia_e_avanca(amb, capsys):
    base_antes = dict(amb.armazem.releases["dados-2026-11"])
    assert g.main(["--uf", "AC", "--limite", "2"]) == 0
    saida = capsys.readouterr()
    resumo = json.loads(saida.out.strip().splitlines()[-1])
    assert resumo["processados"] == 2
    assert resumo["melhorados"] == 2
    assert resumo["erros"] == 0
    assert resumo["acertos_cache"] == 0
    assert resumo["enviados_api"] == 2

    # A empresa já enriquecida vem primeiro.
    assert [q["street"] for q in amb.consultas] == ["102 RUA FICTICIA 2", "101 RUA FICTICIA 1"]
    assert all(q["city"] == "Rio Branco" for q in amb.consultas)
    assert amb.esperas and min(amb.esperas) > 0

    enr = amb.armazem.releases["enriquecimento"]
    assert set(enr) == {"atual.parquet.aes", g.CACHE_ARQUIVO, g.GEO_ATUAL_ARQUIVO, g.ESTADO_ARQUIVO}
    for nome in (g.CACHE_ARQUIVO, g.GEO_ATUAL_ARQUIVO, g.ESTADO_ARQUIVO):
        assert b"00000001" not in enr[nome]
        from cryptography.exceptions import InvalidTag

        with pytest.raises(InvalidTag):
            de_privado.decifrar_bytes(enr[nome], bytes(32), "nominatim/cache")
    assert len(ler(amb, g.CACHE_ARQUIVO, "nominatim/cache")) == 2
    assert len(ler(amb, g.GEO_ATUAL_ARQUIVO, "nominatim/geo")) == 2
    estado = ler(amb, g.ESTADO_ARQUIVO, "nominatim/estado")
    assert estado["consultas"] == 2 and estado["pendentes_api"] == []

    geo = [p for p in amb.posts if p["url"].endswith("/api/robos/geo")]
    assert len(geo) == 1
    assert geo[0]["headers"]["Authorization"] == "Bearer token-robo-teste"
    assert {i["cnpj"] for i in geo[0]["json"]["itens"]} == {empresa(1)["cnpj"], empresa(2)["cnpj"]}
    assert all(i["pn"] is False and i["uf"] == "AC" and i["nivel"] == 1 for i in geo[0]["json"]["itens"])

    log = saida.out + saida.err
    for privado in ("FICTICIA", "Ficticia", empresa(1)["cnpj"], empresa(2)["cnpj"], "-9.974712", "-67.824321",
                    "Endereco secreto", "token-dados", "token-robo-teste"):
        assert privado not in log

    # Segunda execução: substitui os arquivos e segue para as empresas que faltam.
    amb.consultas.clear()
    amb.posts.clear()
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert [q["street"] for q in amb.consultas] == ["103 RUA FICTICIA 3"]
    assert ultimo_resumo(capsys)["processados"] == 1
    assert len(ler(amb, g.CACHE_ARQUIVO, "nominatim/cache")) == 3  # inclui o resultado negativo
    assert len(ler(amb, g.GEO_ATUAL_ARQUIVO, "nominatim/geo")) == 2
    assert ler(amb, g.ESTADO_ARQUIVO, "nominatim/estado")["consultas"] == 3

    amb.consultas.clear()
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert amb.consultas == []
    assert amb.armazem.releases["dados-2026-11"] == base_antes


def test_main_usa_cache_anterior_sem_consultar(amb, monkeypatch, capsys):
    monkeypatch.delenv("DADOS_TOKEN")
    monkeypatch.setenv("GITHUB_DATA_TOKEN", "token-dados")
    chave = g.chave_endereco("Rua Ficticia 2", "102", "69900000", "Rio Branco", "AC")
    cache = pd.DataFrame([{"chave": chave, "lat": -9.97, "lon": -67.82, "nivel": 2, "precisao": "rua",
                           "osm_tipo": "road", "achou": True, "consultado_em": 1700000000}])
    amb.armazem.releases["enriquecimento"][g.CACHE_ARQUIVO] = parquet(cache, "nominatim/cache")
    assert g.main(["--uf", "AC", "--limite", "1"]) == 0
    assert amb.consultas == []
    r = ultimo_resumo(capsys)
    assert r["acertos_cache"] == 1 and r["melhorados"] == 1 and r["enviados_api"] == 1


@pytest.mark.parametrize("status", [429, 403])
def test_main_persiste_parada_por_bloqueio(amb, status, capsys):
    amb.status_nominatim = status
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert len(amb.consultas) == 1
    assert ler(amb, g.ESTADO_ARQUIVO, "nominatim/estado")["parado_ate"] == g._hoje_utc()
    amb.status_nominatim = 200
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert len(amb.consultas) == 1
    assert ultimo_resumo(capsys)["parou_por"].startswith("parado_ate:")


def test_main_respeita_teto_diario(amb, capsys):
    amb.armazem.releases["enriquecimento"][g.ESTADO_ARQUIVO] = de_privado.cifrar_bytes(
        json.dumps({"dia": g._hoje_utc(), "consultas": 999, "parado_ate": None}).encode(), CHAVE, "nominatim/estado"
    )
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert len(amb.consultas) == 1
    assert ultimo_resumo(capsys)["parou_por"] == "teto_diario"
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    assert len(amb.consultas) == 1


def test_main_falha_da_api_guarda_pendentes_e_reenvia(amb, capsys):
    amb.status_api = 503
    assert g.main(["--uf", "AC", "--limite", "1"]) == 1
    estado = ler(amb, g.ESTADO_ARQUIVO, "nominatim/estado")
    assert [i["cnpj"] for i in estado["pendentes_api"]] == [empresa(2)["cnpj"]]

    amb.status_api = 200
    amb.posts.clear()
    amb.consultas.clear()
    assert g.main(["--uf", "AC", "--limite", "1"]) == 0
    geo = [p for p in amb.posts if p["url"].endswith("/api/robos/geo")]
    assert [i["cnpj"] for i in geo[0]["json"]["itens"]] == [empresa(2)["cnpj"], empresa(1)["cnpj"]]
    assert ler(amb, g.ESTADO_ARQUIVO, "nominatim/estado")["pendentes_api"] == []
    assert len(amb.consultas) == 1


def test_main_nao_recomeca_se_estado_corrompido(amb):
    amb.armazem.releases["enriquecimento"][g.ESTADO_ARQUIVO] = b"corrompido"
    with pytest.raises(SystemExit):
        g.main(["--uf", "AC", "--limite", "1"])
    assert amb.consultas == []
    assert amb.armazem.releases["enriquecimento"][g.ESTADO_ARQUIVO] == b"corrompido"


def test_main_recupera_troca_interrompida(amb):
    assert g.main(["--uf", "AC", "--limite", "1"]) == 0
    enr = amb.armazem.releases["enriquecimento"]
    enr[g.CACHE_ARQUIVO + ".novo"] = enr.pop(g.CACHE_ARQUIVO)
    assert g.main(["--uf", "AC", "--limite", "1"]) == 0
    assert g.CACHE_ARQUIVO + ".novo" not in enr
    assert len(ler(amb, g.CACHE_ARQUIVO, "nominatim/cache")) == 2


def test_main_cria_release_de_enriquecimento_se_nao_existe(amb):
    del amb.armazem.releases["enriquecimento"]
    assert g.main(["--uf", "AC", "--limite", "1"]) == 0
    assert g.CACHE_ARQUIVO in amb.armazem.releases["enriquecimento"]


@pytest.mark.parametrize("problema", ["sem_release", "sem_manifesto", "publico"])
def test_main_recusa_base_indisponivel_ou_publica(amb, problema):
    if problema == "sem_release":
        del amb.armazem.releases["dados-2026-11"]
    elif problema == "sem_manifesto":
        del amb.armazem.releases["dados-2026-11"]["manifesto.json"]
    else:
        amb.armazem.privado = False
    with pytest.raises(SystemExit):
        g.main(["--uf", "AC", "--limite", "1"])
    assert amb.consultas == []


def test_fila_em_blocos_igual_a_selecao_completa(amb, tmp_path):
    for nome, corpo in amb.armazem.releases["dados-2026-11"].items():
        (tmp_path / nome).write_bytes(corpo)
    completo = de_privado.ler_uf(tmp_path / "privado-AC.bin", tmp_path / "privado-AC.indice",
                                 versao="2026-11", uf="AC", chave=CHAVE)
    enriq = {empresa(2)["cnpj"]: 2}
    esperada = g.selecionar_fila(completo, enriquecidos_cnpjs=enriq, limite=20)
    fila = g.ler_fila_cifrada(tmp_path / "privado-AC.bin", tmp_path / "privado-AC.indice", versao="2026-11",
                              uf="AC", chave=CHAVE, limite=20, enriquecidos=enriq, feitos=set())
    assert list(fila["cnpj"]) == list(esperada["cnpj"])


def test_main_local_nao_envia(amb, tmp_path):
    pasta = tmp_path / "local"
    pasta.mkdir()
    for nome, corpo in amb.armazem.releases["dados-2026-11"].items():
        (pasta / nome).write_bytes(corpo)
    assert g.main(["--uf", "AC", "--limite", "1", "--privado-dir", str(pasta)]) == 0
    assert amb.posts == []
    shutil.rmtree(pasta)


def test_executar_nao_publica_mensagem_de_erro_com_dados(monkeypatch, capsys):
    def falha():
        raise ValueError("Rua Ficticia 1 00000001000191")

    monkeypatch.setattr(g, "main", falha)
    assert g.executar() == 1
    out = capsys.readouterr()
    assert "ValueError" in out.err
    assert "Ficticia" not in out.err and "00000001000191" not in out.err


def test_workflow_passa_o_mesmo_ambiente_do_enriquecimento():
    raiz = Path(__file__).resolve().parents[1] / ".github" / "workflows"
    geo = (raiz / "geocodificar.yml").read_text().splitlines()
    enr = (raiz / "enriquecimento.yml").read_text().splitlines()
    for nome in ("GEOMARKET_REPO_DADOS", "GEOMARKET_API_URL", "GITHUB_DATA_TOKEN", "GEOMARKET_DATA_KEY",
                 "ROBO_TOKEN", "GEOMARKET_MES", "PYTHONPATH"):
        linha = next(x.strip() for x in enr if x.strip().startswith(nome + ":"))
        assert linha in [x.strip() for x in geo], nome
    assert any(x.strip() == "environment: geocodificar" for x in geo)
    assert any('cron: "17 3,9,15,21 * * *"' in x for x in geo)


def enriquecimento(i: int, extra: dict | None = None, **k) -> dict:
    return {
        "cnpj": empresa(i)["cnpj"], "site": None, "sancao": False, "divida": False,
        "nota_faixa": 0, "redes": False, "cardapio": False,
        "extra": json.dumps(extra) if extra is not None else None,
    } | k


SITE = "https://empresa.exemplo.test"
FICHA_COMPLETA = {
    "ficha": {
        "v": 2,
        "cardapio": {"tem": True, "url": None, "tipo": "html", "qtd": 1, "itens": [{"n": "Pizza"}]},
        "resumo": "Pizzaria com forno a lenha e salão.",
        "sinais": {"whatsapp": True},
    }
}
FICHA_VAZIA = {"ficha": {"v": 2, "cardapio": {"tem": False, "url": None, "tipo": None, "qtd": 0, "itens": []}}}


def cenario_qualidade():
    # Entrada propositalmente fora da ordem esperada.
    empresas = [
        empresa(10, score="100", nivel="2"),  # já na rua (nível 2) -> fora da fila
        empresa(9, score="20"),               # qualidade 0 -> grupo 2
        empresa(8, score="20"),               # qualidade 2, empate com a 5 e a 6
        empresa(7, score="0", pn="1"),        # 2135 -> fora
        empresa(6, score="20"),               # qualidade 2
        empresa(5, score="20"),               # qualidade 2
        empresa(4, score="60"),               # qualidade 2
        empresa(3, score="100"),              # qualidade 0 -> grupo 2
        empresa(2, score="90"),               # qualidade 1
        empresa(1, score="1"),                # qualidade 8
        empresa(11, score="0"),               # prioridade em selecionar_fila
    ]
    linhas = [
        enriquecimento(10, FICHA_VAZIA),
        enriquecimento(9, {"subtipo": {"id": 1, "c": 90, "o": "nome"}, "alerta": "sem resposta"}),
        enriquecimento(8, {"nota": 4.2}, nota_faixa=6),
        enriquecimento(7, FICHA_COMPLETA, site=SITE),
        enriquecimento(6, site=SITE),
        enriquecimento(5, site=SITE),
        enriquecimento(4, site=SITE),
        enriquecimento(3),
        enriquecimento(2, redes=True),
        enriquecimento(1, {**FICHA_COMPLETA, "nota": 4.7}, site=SITE, cardapio=True, nota_faixa=7),
    ]
    esperado = [empresa(i)["cnpj"] for i in (1, 4, 5, 6, 8, 2, 3, 9)]  # 10 está no nível 2 e não entra
    return empresas, esquema.normalizar(pd.DataFrame(linhas)), esperado


def test_calcular_qualidade_conta_achados_reais():
    _, dados, _ = cenario_qualidade()
    q = g.calcular_qualidade(dados)
    c = lambda i: empresa(i)["cnpj"]
    assert q == {c(1): 8, c(2): 1, c(4): 2, c(5): 2, c(6): 2, c(7): 6, c(8): 2}
    assert g.calcular_qualidade(None) == {}
    assert g.calcular_qualidade(esquema.vazio()) == {}

    outros = pd.DataFrame([
        enriquecimento(20, sancao=True),
        enriquecimento(21, {"resumo": "Loja de roupas no centro da cidade."}),
        enriquecimento(22, cardapio=pd.NA, redes=pd.NA, nota_faixa=float("nan"), site=float("nan")),
        enriquecimento(23, {"cardapio": "mencionado"}),
    ])
    assert g.calcular_qualidade(outros) == {c(20): 1, c(21): 1}


@pytest.mark.parametrize("limite", [20, 3])
def test_filas_priorizam_qualidade_depois_score_e_cnpj(amb, tmp_path, limite):
    empresas, dados, esperado = cenario_qualidade()
    for nome, corpo in gravar_base(empresas).items():
        (tmp_path / nome).write_bytes(corpo)
    qualidade = g.calcular_qualidade(dados)
    qualidade[empresa(3)["cnpj"]] = 0  # presença explícita com zero também cai nos grupos finais

    completo = de_privado.ler_uf(tmp_path / "privado-AC.bin", tmp_path / "privado-AC.indice",
                                 versao="2026-11", uf="AC", chave=CHAVE)
    # A empresa 11, sem prioridade, fica no fim do grupo 2.
    completo_esperado = esperado + [empresa(11)["cnpj"]]

    fluxo = g.ler_fila_cifrada(tmp_path / "privado-AC.bin", tmp_path / "privado-AC.indice", versao="2026-11",
                               uf="AC", chave=CHAVE, limite=limite, enriquecidos=qualidade, feitos=set())
    assert list(fluxo["cnpj"]) == completo_esperado[:limite]

    comum = g.selecionar_fila(completo, enriquecidos_cnpjs=qualidade, limite=limite)
    assert list(comum["cnpj"]) == completo_esperado[:limite]

    prio = g.selecionar_fila(completo, prioridade_cnpjs={empresa(11)["cnpj"]},
                             enriquecidos_cnpjs=qualidade, limite=limite)
    assert list(prio["cnpj"]) == ([empresa(11)["cnpj"]] + esperado)[:limite]


def test_main_consulta_na_ordem_de_qualidade_e_score(amb, capsys):
    empresas, dados, esperado = cenario_qualidade()
    amb.armazem.releases["dados-2026-11"] = gravar_base(empresas)
    amb.armazem.releases["enriquecimento"]["atual.parquet.aes"] = parquet(dados, "enriquecimento/atual.parquet")
    assert g.main(["--uf", "AC", "--limite", "20"]) == 0
    ordem = [int(q["street"].split()[-1]) for q in amb.consultas]
    assert ordem == [1, 4, 5, 6, 8, 2, 3, 9, 11]  # 10 (nível 2) fica fora
    saida = capsys.readouterr()
    for cnpj in esperado:
        assert cnpj not in saida.out + saida.err
