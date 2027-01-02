"""Grafia aproximada do CNEFE: nomes com número, casos duvidosos e travas do plano de importação."""

import json
import sqlite3
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import duckdb
import pandas as pd
import pytest
from test_geo_cnefe import _preparar

from geomarket import geo
from geomarket import importar_geo_diff as imp

BRT = ZoneInfo("America/Sao_Paulo")
NOITE = datetime(2027, 1, 1, 21, 30, tzinfo=BRT)
CEP = 69900050


def _pontos(rua="BENJAMIN CONSTANT", bairro="CENTRO", lat=-9.97):
    return [(CEP, rua, n, bairro, lat - k * 0.0001, -67.81) for k, n in enumerate((100, 110, 120))]


def _caso(tmp_path, rua="BENJMIN CONSTANT", numero="110", bairro="CENTRO", pontos=None, tipo="pj", extra=()):
    empresas = [("A", rua, numero, str(CEP), bairro, tipo), *extra]
    return _preparar(tmp_path, empresas, _pontos() if pontos is None else pontos)


def _sem_fuzzy(tmp_path, monkeypatch, **kw):
    """Resultado da cascata sem grafia aproximada."""
    pasta = tmp_path / "sem"
    pasta.mkdir()
    with monkeypatch.context() as m:
        m.setattr(geo, "FUZZY_MIN", 2.0)
        m.setattr(geo, "FUZZY_MARGEM", 0.02)
        return _caso(pasta, **kw)


def test_grafia_confiavel_sobe_para_rua(tmp_path):
    r = _caso(tmp_path)
    assert r.loc["A", "nivel"] == 2
    assert r.loc["A", "lat"] == pytest.approx(-9.9701)


@pytest.mark.parametrize(
    "empresa,cnefe",
    [
        ("RAMAL CASTELO BRANCO 2", "RAMAL CASTELO BRANCO 3"),
        ("RAMAL CASTELO BRANCO 2", "RAMAL CASTELO BRANCO 2A"),
        ("RODOVIA BR364 ACRE", "RODOVIA BR368 ACRE"),
        ("RODOVIA BR 364 ACRE", "RODOVIA BR 365 ACRE"),
        ("ESTRADA CASTELO BRANCO DOIS", "ESTRADA CASTELO BRANCO TRES"),
        ("ESTRADA CASTELO BRANCO PRIMEIRA", "ESTRADA CASTELO BRANCO TERCEIRA"),
        ("ESTRADA CASTELO BRANCO 3ª", "ESTRADA CASTELO BRANCO 4ª"),
        ("IMPERADOR PEDRO SEGUNDO", "IMPERADOR PEDRO SEGUNDA"),
        ("IMPERADOR DOM PEDRO II", "IMPERADOR DOM PEDRO III"),
        ("BENJAMIN CONSTANT", "BENJAMIN CONSTANT 1"),
        ("BENJAMIN CONSTANT 1", "BENJAMIN CONSTANT"),
        ("BENJAMIN CONSTANT", "BENJAMIN CONSTANT ZERO"),
    ],
)
def test_nao_usa_grafia_aproximada_em_nome_com_numero(tmp_path, monkeypatch, empresa, cnefe):
    pontos = _pontos(cnefe)
    # Garante que o par estaria acima do limite de grafia aproximada, ou pelo menos confirma o bloqueio.
    r = _caso(tmp_path, rua=empresa, pontos=pontos)
    base = _sem_fuzzy(tmp_path, monkeypatch, rua=empresa, pontos=pontos)
    assert r.loc["A", "nivel"] >= 3
    pd.testing.assert_frame_equal(r, base)


def test_detecta_numeros_e_preserva_casamento_exato(tmp_path):
    con = duckdb.connect()
    con.execute(geo.macros())
    com = ["RAMAL 2", "BR364", "BR 364", "RAMAL DOIS", "Primeiro de Maio", "SEGUNDA ETAPA", "3ª RUA", "DOM PEDRO II", "RUA 0"]
    sem = ["FLORES", "BENJAMIN CONSTANT", "CASTELO BRANCO", None, ""]
    for t in com:
        assert con.execute("SELECT tem_numero(?)", [t]).fetchall()[0][0], t
    for t in sem:
        assert not con.execute("SELECT tem_numero(?)", [t]).fetchall()[0][0], t

    for a, b in [("RAMAL CASTELO BRANCO 2", "RAMAL CASTELO BRANCO 3"), ("RODOVIA BR 364 ACRE", "RODOVIA BR 365 ACRE")]:
        assert con.execute("SELECT jaro_winkler_similarity(chave_rua(?), chave_rua(?))", [a, b]).fetchall()[0][0] >= geo.FUZZY_MIN

    empresas = [
        ("E", "RAMAL CASTELO BRANCO 2", "110", str(CEP), "CENTRO", "pj"),
        ("V", "RAMAL CASTELO BRANCO DOIS", "115", str(CEP), "CENTRO", "pj"),
    ]
    r = _preparar(tmp_path, empresas, _pontos("RAMAL CASTELO BRANCO 2"))
    assert r.loc["E", "nivel"] == 1
    assert r.loc["V", "nivel"] == 2


@pytest.mark.parametrize(
    "kwargs",
    [
        {"numero": "SN"},  # sem número para confirmar
        {"numero": "221"},  # 101 números depois do último ponto
        {"bairro": "OUTRO BAIRRO"},  # bairro incompatível
        {"rua": "RAIMUNDO CARNEIRO LIMA", "pontos": _pontos("RAIMUNDA CARNEIRO LIMA")},
        {"rua": "FRANCISCO XAVIER", "pontos": _pontos("FRANCISCO XAVIER MAIA")},
        {  # duas candidatas muito próximas
            "rua": "MARIO COVAS FILHO JUNIOR",
            "numero": "110",
            "pontos": _pontos("MARIO COVAS FILHO JUNIORA") + _pontos("MARIO COVAS FILHO JUNIOX", lat=-9.971),
        },
        {  # a rua com o mesmo nome existe no CEP, mas espalhada
            "pontos": _pontos()
            + [(CEP, "BENJMIN CONSTANT", 900, "CENTRO", -9.70, -67.50), (CEP, "BENJMIN CONSTANT", 910, "CENTRO", -9.60, -67.40)]
        },
        {  # o bairro da empresa existe na rua, mas o número próximo fica em outro bairro
            "pontos": [(CEP, "BENJAMIN CONSTANT", 110, "DISTANTE", -9.80, -67.70), (CEP, "BENJAMIN CONSTANT", 800, "CENTRO", -9.90, -67.80)]
        },
    ],
)
def test_grafia_duvidosa_nao_sobe_de_nivel(tmp_path, monkeypatch, kwargs):
    r = _caso(tmp_path, **kwargs)
    base = _sem_fuzzy(tmp_path, monkeypatch, **kwargs)
    assert r.loc["A", "nivel"] >= 3
    pd.testing.assert_frame_equal(r, base)


def test_rua_de_mesmo_nome_tem_prioridade_sobre_grafia_aproximada(tmp_path):
    pontos = _pontos() + [(69900060, "BENJMIN CONSTANT", 900, "OUTRO", -9.80, -67.70)]
    r = _caso(tmp_path, pontos=pontos)
    assert r.loc["A", "nivel"] == 2
    assert r.loc["A", "lat"] == pytest.approx(-9.80)


def test_grafia_confiavel_nao_expoe_pessoa_natural(tmp_path):
    r = _caso(tmp_path, tipo="pn")
    assert r.loc["A", "nivel"] >= 4


def _registro(**mudancas):
    v = {
        "regras": geo.FUZZY_VERSION,
        "assinatura": geo.assinatura_fuzzy(),
        "manual": True,
        "tipo": "grafia_aproximada",
        "amostra": 50,
        "erros_claros": 1,
        "duvidosos": 2,
    }
    v.update(mudancas)
    return v


def _dados(n=3):
    antes = pd.DataFrame({
        "cnpj": [str(i + 1).zfill(14) for i in range(n)],
        "nivel": [3] * n,
        "lat": [-9.9] * n,
        "lon": [-67.8] * n,
    })
    depois = antes.copy()
    # A primeira linha permanece igual.
    depois.loc[1:, "nivel"] = 2
    return antes, depois


def _por_uf(v, uf="AC"):
    """Guarda o registro no formato por UF, como no repositório."""
    return {"formato": "por_uf", "ufs": {uf: v}}


def _arquivo(tmp_path, conteudo):
    p = tmp_path / "validacao.json"
    p.write_text(conteudo if isinstance(conteudo, str) else json.dumps(conteudo))
    return p


def test_validacao_registrada_no_repositorio_libera_importacao():
    v = imp.conferir_validacao(uf="AC")
    assert v["amostra"] >= 50
    assert v["erros_claros"] / v["amostra"] <= 0.02


def test_validacao_no_limite_de_2_por_cento_aceita(tmp_path):
    antes, depois = _dados()
    p = _arquivo(tmp_path, _por_uf(_registro(erros_claros=1)))
    r = imp.planejar(antes, depois, "AC", tmp_path / "p", agora=NOITE, validacao=p)
    assert r["nesta_execucao"] == 2


@pytest.mark.parametrize(
    "mudancas",
    [
        {"erros_claros": 2},
        {"erros_claros": 5, "amostra": 100},
        {"amostra": 0, "erros_claros": 0, "duvidosos": 0},
        {"amostra": 49, "erros_claros": 0},
        {"erros_claros": -1},
        {"erros_claros": False},
        {"erros_claros": "0"},
        {"duvidosos": 50},
        {"manual": False},
        {"tipo": "outra"},
        {"regras": "antiga"},
        {"assinatura": "antiga"},
    ],
)
def test_validacao_reprovada_ou_invalida_recusa(tmp_path, mudancas):
    antes, depois = _dados()
    p = _arquivo(tmp_path, _por_uf(_registro(**mudancas)))
    saida = tmp_path / "p"
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes, depois, "AC", saida, agora=NOITE, validacao=p)
    assert not saida.exists()
    with pytest.raises(imp.ImportacaoRecusada):
        imp.sql_do_lote("AC", imp.diff_geo(antes, depois), total_diff=2, parte=1, partes=1, agora=NOITE, validacao=p)


@pytest.mark.parametrize("conteudo", [None, "{", "[]", "{}"])
def test_validacao_ausente_ou_ilegivel_recusa(tmp_path, monkeypatch, conteudo):
    antes, depois = _dados()
    p = tmp_path / "nao-existe.json" if conteudo is None else _arquivo(tmp_path, conteudo)
    monkeypatch.setattr(imp, "VALIDACAO", p)
    saida = tmp_path / "p"
    saida.mkdir()
    (saida / "anterior.txt").write_text("mantido")
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes, depois, "AC", saida, agora=NOITE)
    assert (saida / "anterior.txt").read_text() == "mantido"
    assert not list(saida.glob("*.sql"))

    antes.to_parquet(tmp_path / "antes.parquet")
    depois.to_parquet(tmp_path / "depois.parquet")
    assert imp.main(["--antes", str(tmp_path / "antes.parquet"), "--depois", str(tmp_path / "depois.parquet"),
                     "--uf", "AC", "--saida", str(tmp_path / "cli")]) == 2
    assert not (tmp_path / "cli").exists()


def test_lotes_so_diff_com_auditoria_primeiro(tmp_path):
    antes, depois = _dados(452)
    imp.planejar(antes, depois, "AC", tmp_path / "p", agora=NOITE)
    arquivos = sorted((tmp_path / "p").glob("*.sql"))
    assert len(arquivos) == 3
    db = sqlite3.connect(":memory:")
    db.executescript("""
      CREATE TABLE admin_auditoria (id INTEGER PRIMARY KEY AUTOINCREMENT, em INTEGER NOT NULL, por TEXT NOT NULL,
                                    acao TEXT NOT NULL, de TEXT, para TEXT);
      CREATE TABLE geo_enriquecimento (cnpj TEXT PRIMARY KEY, uf TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
                                    nivel INTEGER, precisao TEXT, fonte TEXT, atualizado_em INTEGER) WITHOUT ROWID;
    """)
    for i, arq in enumerate(arquivos):
        sql = arq.read_text()
        comandos = [linha for linha in sql.splitlines() if linha.strip() and not linha.lstrip().startswith("--")]
        assert comandos[0].startswith("INSERT INTO admin_auditoria ")
        assert sql.startswith("INSERT INTO admin_auditoria ")
        assert len(comandos) - 1 <= imp.LOTE_SQL
        assert all(c.startswith("INSERT INTO geo_enriquecimento ") for c in comandos[1:])
        assert f"'{antes.loc[0, 'cnpj']}'" not in sql
        db.executescript(sql)
        detalhe = json.loads(db.execute("SELECT para FROM admin_auditoria ORDER BY id DESC").fetchone()[0])
        assert detalhe["linhas"] == len(comandos) - 1 == (51 if i == 2 else 200)
    assert db.execute("SELECT count(*) FROM geo_enriquecimento").fetchone()[0] == 451

    db.execute("UPDATE geo_enriquecimento SET atualizado_em = 0")
    db.executescript(arquivos[0].read_text())
    assert db.execute("SELECT count(*) FROM geo_enriquecimento WHERE atualizado_em <> 0").fetchone()[0] == 0

    vazio = imp.planejar(depois, depois, "AC", tmp_path / "vazio", agora=NOITE)
    assert vazio["nesta_execucao"] == 0 and not list((tmp_path / "vazio").glob("*.sql"))


@pytest.mark.parametrize(
    "kwargs",
    [
        {"agora": datetime(2027, 1, 1, 20, 59, tzinfo=BRT)},
        {"agora": datetime(2027, 1, 1, 23, 59, tzinfo=UTC)},  # 20:59 BRT
        {"agora": datetime(2027, 1, 2, 3, 0, tzinfo=UTC)},  # 00:00 BRT
        {"agora": NOITE, "escritas_hoje": 59_998},  # 2 linhas + auditoria passa de 60.000
        {"agora": NOITE, "escritas_hoje": -1},
        {"agora": NOITE, "escritas_hoje": float("nan")},
    ],
)
def test_recusa_horario_e_cota_em_toda_execucao(tmp_path, kwargs):
    antes, depois = _dados()
    for nome in ("um", "dois"):
        with pytest.raises(imp.ImportacaoRecusada):
            imp.planejar(antes, depois, "AC", tmp_path / nome, **kwargs)
        assert not (tmp_path / nome).exists()
    with pytest.raises(imp.ImportacaoRecusada):
        imp.sql_do_lote("AC", imp.diff_geo(antes, depois), total_diff=2, parte=1, partes=1, **kwargs)


def test_limite_maximo_nao_pode_ser_aumentado_e_cnpj_repetido_recusa(tmp_path):
    antes, depois = _dados(10_003)
    r = imp.planejar(antes, depois, "AC", tmp_path / "p", agora=NOITE, max_linhas=999_999)
    assert r["nesta_execucao"] == 10_000
    assert r["restam"] == 2
    arquivos = list((tmp_path / "p").glob("*.sql"))
    assert len(arquivos) == 50
    assert all(p.read_text().startswith("INSERT INTO admin_auditoria ") for p in arquivos)

    with pytest.raises(imp.ImportacaoRecusada):
        imp.sql_do_lote("AC", imp.diff_geo(antes, depois), total_diff=10_002, parte=1, partes=1, agora=NOITE)

    duplicado = pd.concat([depois.head(3), depois.head(1)])
    with pytest.raises(imp.ImportacaoRecusada):
        imp.planejar(antes.head(3), duplicado, "AC", tmp_path / "dup", agora=NOITE)

    # 00:00 UTC do dia seguinte = 21:00 BRT, primeiro horário permitido.
    inicio = datetime(2027, 1, 2, 0, 0, tzinfo=UTC)
    assert imp.planejar(antes.head(3), depois.head(3), "AC", tmp_path / "ok", agora=inicio)["nesta_execucao"] == 2
    assert imp.planejar(antes.head(3), depois.head(3), "AC", tmp_path / "ok2",
                        agora=inicio + timedelta(hours=2, minutes=59))["nesta_execucao"] == 2


def _planejar(uf, validacao, tmp_path, nome="p"):
    antes, depois = _dados()
    return imp.planejar(antes, depois, uf, tmp_path / nome, agora=NOITE, validacao=validacao)


def test_validacao_do_repositorio_e_por_uf_e_so_o_ac_esta_validado():
    bruto = json.loads(imp.VALIDACAO.read_text(encoding="utf-8"))
    assert set(bruto["ufs"]) == {"AC"}
    ac = bruto["ufs"]["AC"]
    assert (ac["uf"], ac["amostra"], ac["erros_claros"], ac["duvidosos"]) == ("AC", 50, 0, 1)
    assert imp.conferir_validacao(uf="ac")["amostra"] == 50


@pytest.mark.parametrize("uf", ["SP", "RJ", "MG", "BA", "TO"])
def test_uf_sem_amostra_propria_fica_bloqueada_mesmo_com_ac_aprovado(tmp_path, uf):
    with pytest.raises(imp.ImportacaoRecusada, match="amostra manual própria"):
        _planejar(uf, None, tmp_path)
    assert not (tmp_path / "p").exists()
    antes, depois = _dados()
    with pytest.raises(imp.ImportacaoRecusada):
        imp.sql_do_lote(uf, imp.diff_geo(antes, depois), total_diff=2, parte=1, partes=1, agora=NOITE)


def test_amostra_do_ac_nao_vale_para_outra_uf_mesmo_copiada(tmp_path):
    ac = json.loads(imp.VALIDACAO.read_text(encoding="utf-8"))["ufs"]["AC"]
    # Registro do AC guardado sob a chave SP, ou solto no formato antigo.
    for conteudo in ({"ufs": {"SP": ac}}, ac, {"ufs": {"AC": ac}}):
        p = _arquivo(tmp_path, conteudo)
        with pytest.raises(imp.ImportacaoRecusada):
            _planejar("SP", p, tmp_path)
        assert not (tmp_path / "p").exists()


def test_cada_uf_usa_a_propria_amostra(tmp_path):
    sp = _registro(uf="SP")
    p = _arquivo(tmp_path, {"formato": "por_uf", "ufs": {"AC": _registro(), "SP": sp}})
    assert _planejar("SP", p, tmp_path)["nesta_execucao"] == 1  # SP nunca entra inteiro numa execução
    assert _planejar("AC", p, tmp_path, "q")["nesta_execucao"] == 2
    with pytest.raises(imp.ImportacaoRecusada):
        _planejar("RJ", p, tmp_path, "r")


@pytest.mark.parametrize("mudancas", [{"amostra": 49}, {"erros_claros": 2}, {"manual": False}, {"assinatura": "antiga"}])
def test_amostra_propria_reprovada_bloqueia_a_uf(tmp_path, mudancas):
    p = _arquivo(tmp_path, {"ufs": {"AC": _registro(), "SP": _registro(uf="SP", **mudancas)}})
    with pytest.raises(imp.ImportacaoRecusada):
        _planejar("SP", p, tmp_path)
    assert _planejar("AC", p, tmp_path, "q")["nesta_execucao"] == 2


def test_registro_antigo_solto_sem_uf_nao_libera_nenhuma_uf(tmp_path):
    v = _registro()
    v.pop("uf", None)
    p = _arquivo(tmp_path, v)
    for uf in ("AC", "SP"):
        with pytest.raises(imp.ImportacaoRecusada):
            _planejar(uf, p, tmp_path, uf)
