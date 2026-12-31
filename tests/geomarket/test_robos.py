"""Execução dos robôs: partes por UF, junção única, fila que avança e cota de busca. Sem rede."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import pytest

from geomarket import cnpj
from geomarket.enriquecimento import a_lote, b_sites, cota_busca, d_reputacao, deposito, esquema, estado, orquestra, rede

CHAVE = bytes(range(32))
DIA = 86400


class ReleaseFalsa:
    """A release do GitHub em memória, com os mesmos nomes de método de publicar.Release."""

    def __init__(self):
        self.corpos: dict[str, bytes] = {}

    @property
    def arquivos(self):
        return self.corpos

    def abrir(self, criar=False):
        return True

    def trazer(self, nome: str, destino: Path):
        destino.write_bytes(self.corpos[nome])

    def enviar(self, nome: str, caminho: Path):
        self.corpos[nome] = caminho.read_bytes()

    def apagar(self, nome: str):
        del self.corpos[nome]

    def renomear(self, de: str, para: str):
        assert para not in self.corpos
        self.corpos[para] = self.corpos.pop(de)


def linha(c, **k):
    return {"cnpj": c, "site": None, "sancao": False, "divida": False, "nota_faixa": 0, "redes": False, "cardapio": False, "extra": None} | k


def base(tmp_path: Path, uf: str, n: int = 12) -> Path:
    alvo = tmp_path / f"v-{uf}.parquet"
    pd.DataFrame([
        {"cnpj": f"{uf}{i:06d}0001{i % 100:02d}", "razao": f"EMPRESA {i}", "fantasia": None, "email": f"a@loja{i}.com.br", "email_tipo": "proprio",
         "email_contador": False, "tom": 3550308, "cnae": "5611201", "uf": uf, "pn": i == 0}
        for i in range(n)
    ]).to_parquet(alvo, index=False)  # fmt: skip
    return alvo


@pytest.fixture
def sem_rede(monkeypatch):
    """A lê as duas listas e não acha ninguém; B acha o site de todo mundo; C e D ficam desligadas."""
    for v in ("GEMINI_API_KEY", "GROQ_API_KEY", "TAVILY_API_KEY", "GEOMARKET_API_URL", "SCRAPE_GOOGLE_MAPS", "SCRAPE_RECLAME_AQUI", "SCRAPE_INSTAGRAM", "INSTAGRAM_GRAPH_TOKEN"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setattr(a_lote, "_cnpjs_transparencia", lambda *a: set())

    def b(emp, *, limite, htmls=None, marcas=None, **k):
        marcas += [estado.marca(c, "B", "achou", "", "site", AGORA[0]) for c in emp["cnpj"]]
        return esquema.normalizar(pd.DataFrame([linha(c, site=f"https://{c.lower()}.com.br") for c in emp["cnpj"]]))

    monkeypatch.setattr(b_sites, "enriquecer_por_email", b)
    monkeypatch.setattr(orquestra, "Rede", lambda: rede.Rede(resolver=lambda *a: []))
    AGORA[0] = 1_800_000_000


AGORA = [1_800_000_000]


def rodar(tmp_path, uf, **k):
    dados = tmp_path / f"runner-{uf}"
    return dados, orquestra.rodar(dados, uf=uf, vendaveis=base(tmp_path, uf), limite_b=4, agora=AGORA[0], **k)


# P3
def test_ufs_em_paralelo_nao_se_apagam(tmp_path, sem_rede):
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    plano = deposito.planejar(dep, "9.1", ["SP", "RJ"])
    assert [p["uf"] for p in plano] == ["SP", "RJ"] and sum(p["tavily"] for p in plano) == 7
    # As duas partem do mesmo ponto e terminam em qualquer ordem.
    for uf in ("SP", "RJ"):
        dados, _ = rodar(tmp_path, uf)
        assert dep.enviar_parte(dados / "enriquecimento", "9.1", uf)
    assert all(b"loja" not in c and b"com.br" not in c for n, c in rel.corpos.items() if n.startswith("parte-"))
    r = dep.juntar("9.1")
    assert r["partes"] == 2 and not r["partes_ruins"]
    atual = dep.atual()
    assert sorted(atual["cnpj"].str[:2].value_counts().items()) == [("RJ", 4), ("SP", 4)]
    assert not [n for n in rel.corpos if n.startswith("parte-")]
    # Rodar de novo sem partes não muda nem apaga nada.
    antes = rel.corpos["atual.parquet.aes"]
    dep.juntar("9.2")
    assert rel.corpos["atual.parquet.aes"] == antes


def test_juntar_guarda_a_versao_anterior_e_sobrevive_a_parte_estragada(tmp_path, sem_rede):
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    for ex, uf in (("1.1", "SP"), ("2.1", "RJ")):
        dados, _ = rodar(tmp_path, uf)
        dep.enviar_parte(dados / "enriquecimento", ex, uf)
        if uf == "RJ":
            rel.corpos["parte-2.1-MG.zip.aes"] = b"lixo" * 20
        r = dep.juntar(ex)
    assert r["partes"] == 1 and r["partes_ruins"] == ["parte-2.1-MG.zip.aes"]
    assert len(dep.atual()) == 8 and "atual-anterior.parquet.aes" in rel.corpos and "atual-nova.parquet.aes" not in rel.corpos
    # Troca interrompida entre os dois nomes: a cópia que existir é usada.
    rel.renomear("atual.parquet.aes", "atual-nova.parquet.aes")
    assert len(dep.atual()) == 8


# P2
def test_carga_mensal_le_o_cifrado_e_para_se_ele_nao_abrir(tmp_path):
    destino = tmp_path / "x" / "atual.parquet"
    assert deposito.trazer_para_carga(None, destino) == 0 and not destino.exists()
    rel = ReleaseFalsa()
    dep = deposito.Deposito(rel, CHAVE)
    assert deposito.trazer_para_carga(dep, destino) == 0
    dep._trocar_atual(esquema.normalizar(pd.DataFrame([linha("11222333000181", site="https://a.com")])))
    assert deposito.trazer_para_carga(dep, destino) == 1
    assert pd.read_parquet(destino).iloc[0]["site"] == "https://a.com"
    with pytest.raises(SystemExit, match="não abriu"):
        deposito.trazer_para_carga(deposito.Deposito(rel, bytes(32)), destino)
    with pytest.raises(SystemExit, match="não abriu"):
        deposito.Deposito(rel, bytes(32)).juntar("1.1")
    rel.corpos = {"estado.parquet.aes": b"x"}
    with pytest.raises(SystemExit, match="perdeu o arquivo atual"):
        dep.atual()


def test_workflow_mensal_usa_o_comando_e_o_de_enriquecimento_tem_um_so_gravador():
    raiz = Path(__file__).resolve().parents[2] / ".github" / "workflows"
    mensal, robos = (raiz / "monthly-etl.yml").read_text(), (raiz / "enriquecimento.yml").read_text()
    assert "geomarket trazer-enriquecimento" in mensal and "|| echo \"Sem enriquecimento" not in mensal
    assert robos.count("robo-juntar") == 1 and "--clobber" not in robos and "group: enriquecimento\n" in robos


# P4
def test_a_fila_avanca_e_volta_depois_do_prazo(tmp_path, sem_rede):
    vistos = []
    for _ in range(4):
        dados, r = rodar(tmp_path, "SP")
        e = estado.ler(dados / "enriquecimento" / "partes" / "SP" / "estado.parquet")
        vistos.append(set(e[e["frente"] == "B"]["cnpj"]))
        AGORA[0] += 3600
    assert [len(v) for v in vistos] == [4, 4, 3, 0]  # 11 empresas; a pessoa natural nunca entra
    assert not vistos[0] & vistos[1] and len(set.union(*vistos)) == 11
    AGORA[0] += 61 * DIA
    dados, r = rodar(tmp_path, "SP")
    e = estado.ler(dados / "enriquecimento" / "partes" / "SP" / "estado.parquet")
    assert set(e[e["frente"] == "B"]["cnpj"]) == vistos[0]  # as mais antigas primeiro


def test_ordem_e_prazos_da_fila():
    t = 1_800_000_000
    cand = pd.DataFrame({"cnpj": [f"{i:014d}" for i in range(1, 8)]})
    m = lambda i, est, dias, frente="B": estado.marca(i, frente, est, em=t - dias * DIA)  # noqa: E731
    e = estado.normalizar([m(1, "achou", 10), m(2, "achou", 70), m(3, "erro", 4), m(4, "nao_achou", 100), m(5, "pendente", 0), m(6, "achou", 1, "C")])
    f = lambda **k: [int(x) for x in estado.fila(cand, e, "B", 10, agora=t, **k)["cnpj"]]  # noqa: E731
    assert f() == [6, 7, 2, 3, 5]  # 1 é recente; 4 não tem site e só volta em 120 dias
    assert f(pedidos={f"{1:014d}"})[0] == 1
    assert estado.fila(cand, e, "B", 0, agora=t).empty


def test_estado_guarda_a_marca_mais_nova_e_conta_tentativas():
    a = estado.normalizar([estado.marca(1, "C", "erro", em=100)])
    b = estado.juntar(a, estado.normalizar([estado.marca(1, "C", "erro", em=200)]))
    assert b.iloc[0]["tentativas"] == 2
    assert estado.juntar(b, b).iloc[0]["tentativas"] == 2
    assert estado.juntar(b, a).iloc[0]["em"] == 200


# P7
def test_frente_que_quebra_nao_apaga_as_outras(tmp_path, sem_rede, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "x")

    def quebra(*a, **k):
        raise RuntimeError("503 do provedor")

    monkeypatch.setattr(orquestra.c_ia, "enriquecer_sites", quebra)
    monkeypatch.setattr(d_reputacao, "enriquecer", quebra)
    dados, r = rodar(tmp_path, "SP")
    assert (r["A"]["estado"], r["B"]["estado"], r["C"]["estado"], r["D"]["estado"]) == ("ok", "ok", "erro", "erro")
    salvo = pd.read_parquet(dados / "enriquecimento" / "partes" / "SP" / "dados.parquet")
    assert len(salvo) == 4 and salvo["site"].notna().all()


def test_job_morto_no_meio_ainda_tem_o_que_enviar(tmp_path, sem_rede, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "x")

    def morre(*a, **k):
        raise KeyboardInterrupt

    monkeypatch.setattr(orquestra.c_ia, "enriquecer_sites", morre)
    with pytest.raises(KeyboardInterrupt):
        rodar(tmp_path, "SP")
    dep = deposito.Deposito(ReleaseFalsa(), CHAVE)
    assert dep.enviar_parte(tmp_path / "runner-SP" / "enriquecimento", "1.1", "SP")
    dep.juntar("1.1")
    assert len(dep.atual()) == 4


def test_lista_de_sancoes_fora_do_ar_nao_vira_sem_sancao(tmp_path, sem_rede, monkeypatch):
    monkeypatch.setattr(a_lote, "_cnpjs_transparencia", lambda s, p, url: None if url == a_lote.CNEP else set())
    dados, r = rodar(tmp_path, "SP", frentes="A")
    assert r["A"]["estado"] == "erro"
    assert set(estado.ler(dados / "enriquecimento" / "estado.parquet")["estado"]) == {"erro"}


def test_quem_saiu_da_lista_perde_a_sancao():
    b = esquema.normalizar(pd.DataFrame([linha("11222333000181", sancao=True, divida=True)]))
    m = lambda est, fonte: estado.normalizar([estado.marca("11222333000181", "A", est, fonte=fonte)])  # noqa: E731
    r = deposito.limpar_sancoes(b, m("nao_achou", "ceis+cnep")).iloc[0]
    assert not r["sancao"] and r["divida"]  # a dívida não foi conferida desta vez
    assert deposito.limpar_sancoes(b, m("erro", "ceis")).iloc[0]["sancao"]


# P9
def test_cnpj_alfanumerico_atravessa_o_enriquecimento():
    assert cnpj.limpar("12.abc.345/01de-35") == "12ABC34501DE35"
    assert cnpj.limpar(191) == "00000000000191"
    assert cnpj.limpar("12ABC345") == cnpj.limpar(None) == cnpj.limpar("12ABC34501DEXX") == ""
    alfa = linha("12.ABC.345/01DE-35", site="https://alfa.com")
    m = esquema.mesclar_linhas(esquema.normalizar(pd.DataFrame([alfa])), esquema.normalizar(pd.DataFrame([linha("12ABC34501DE35", nota_faixa=5)])))
    assert m[["cnpj", "site", "nota_faixa"]].values.tolist() == [["12ABC34501DE35", "https://alfa.com", 5]]


def test_sancoes_aceitam_alfanumerico_e_ignoram_cpf(tmp_path, monkeypatch):
    csv = 'X;"CPF OU CNPJ DO SANCIONADO"\n1;"12.ABC.345/01DE-35"\n2;"123.456.789-09"\n3;"00012345678909"\n'
    cache = tmp_path / "ceis-cnep"
    cache.mkdir()
    hoje = pd.Timestamp.now(tz="America/Sao_Paulo").strftime("%Y%m%d")
    for n in ("ceis", "cnep"):
        (cache / f"{n}-{hoje}.csv").write_text(csv, encoding="latin-1")
    fontes: dict = {}
    r = a_lote.sancao_e_divida(tmp_path, pd.Series(["12ABC34501DE35", "11222333000181"]), fontes=fontes)
    assert r["cnpj"].tolist() == ["12ABC34501DE35"] and fontes == {"ceis": True, "cnep": True, "pgfn": False}
    assert a_lote._so_cnpjs(pd.Series(["12345678909", "123.456.789-09"])) == set()


# Cota de busca
def _dia(d, h=2):
    return datetime(2026, 12, d, h, tzinfo=timezone.utc)


def test_um_mes_inteiro_nunca_passa_de_900(monkeypatch):
    monkeypatch.delenv("TAVILY_BUDGET_MES", raising=False)
    c, gasto = None, 0
    for d in range(1, 32):
        no_dia = 0
        for k, h in enumerate((2, 8, 14, 20)):
            c = cota_busca.abrir(c, _dia(d, h))
            ex = f"{d}.{k}"
            for uf, n in cota_busca.reservar(c, ex, ["SP", "RJ", "MG"]).items():
                no_dia += n
                if uf != "MG" or d % 2:  # MG morre dia sim, dia não, sem prestar contas
                    cota_busca.acertar(c, ex, uf, n)
            c = cota_busca.abrir(json.loads(json.dumps(c)), _dia(d, h))
            cota_busca.fechar(c, ex)
        assert no_dia <= 28
        gasto += no_dia
    assert gasto == c["usadas"] <= 900
    assert cota_busca.abrir(c, datetime(2027, 1, 1, tzinfo=timezone.utc))["usadas"] == 0


def test_reserva_nao_conta_duas_vezes_e_432_para_o_mes():
    c = cota_busca.abrir({"mes": "2026-12", "usadas": 897}, _dia(31))
    assert cota_busca.reservar(c, "1", ["SP", "RJ"]) == {"SP": 2, "RJ": 1}
    assert cota_busca.reservar(c, "2", ["MG"]) == {"MG": 0}
    cota_busca.acertar(c, "1", "SP", 1)
    cota_busca.acertar(c, "1", "SP", 1)
    assert c["usadas"] == 898
    cota_busca.acertar(c, "1", "RJ", 0, esgotada=True)
    assert cota_busca.reservar(c, "3", ["SP"]) == {"SP": 0}


def test_variavel_nao_aumenta_o_teto(monkeypatch):
    monkeypatch.setenv("TAVILY_BUDGET_MES", "5000")
    assert cota_busca.teto_mes() == 900
    monkeypatch.setenv("TAVILY_BUDGET_MES", "100")
    assert cota_busca.teto_mes() == 100


@pytest.mark.parametrize("status", [432, 433])
def test_job_respeita_a_parte_dele_e_para_em_432_433(monkeypatch, tmp_path, status):
    monkeypatch.setenv("TAVILY_LIMITE_JOB", "2")
    monkeypatch.setenv("GEOMARKET_DADOS", str(tmp_path))
    monkeypatch.setattr(d_reputacao, "_TAVILY_BASE_MES", 0)
    monkeypatch.setattr(d_reputacao, "_TAVILY_USADAS_SESSAO", 0)
    monkeypatch.setattr(d_reputacao, "_TAVILY_ESGOTADA", False)

    class S:
        codigo, chamadas = 200, 0

        def post(self, *a, **k):
            self.chamadas += 1
            r = type("R", (), {})()
            r.status_code, r.text, r.json = self.codigo, "limite", lambda: {"results": []}
            return r

    s = S()
    for _ in range(4):
        d_reputacao.buscar_nota_tavily("Padaria Boa", "Campinas", d_reputacao.GuardaFonte(), s, chave="tvly-x")
    assert s.chamadas == 2
    monkeypatch.setenv("TAVILY_LIMITE_JOB", "50")
    s.codigo = status
    for _ in range(3):
        d_reputacao.buscar_nota_tavily("Padaria Boa", "Campinas", d_reputacao.GuardaFonte(), s, chave="tvly-x")
    assert s.chamadas == 3 and d_reputacao.tavily_sessao() == {"tavily": 3, "tavily_esgotada": True}
