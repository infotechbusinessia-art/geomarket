import duckdb
import pytest

from geomarket import receita


@pytest.fixture
def base(brutos, tmp_path):
    saida = tmp_path / "base"
    r = receita.processar(brutos, saida, "2026-11", memoria="1GB", completa=False)
    return saida, r


def linhas(saida, sql):
    return duckdb.connect().execute(sql.format(v=f"read_parquet('{saida}/vendaveis.parquet')", c=f"read_parquet('{saida}/classificados.parquet')")).fetchall()


def test_mei_so_em_contagem(base):
    saida, r = base
    assert r["brasil"]["mei"] == 1
    assert linhas(saida, "SELECT count(*) FROM {v} WHERE cnpj LIKE '00000003%'") == [(0,)]
    # MEI encerrado volta a ser vendável, como pessoa natural.
    assert linhas(saida, "SELECT pn FROM {v} WHERE cnpj LIKE '00000004%'") == [(True,)]


def test_pessoa_natural_sai_sem_nome_nem_contato(base):
    saida, _ = base
    r = linhas(saida, "SELECT razao, fantasia, fone1, fone2, email FROM {v} WHERE pn")
    assert len(r) == 3 and all(x == (None,) * 5 for x in r)


def test_descarta_baixada_exterior_e_digito_errado(base):
    saida, _ = base
    assert linhas(saida, "SELECT count(*) FROM {c} WHERE substr(cnpj, 1, 8) IN ('00000006', '00000007', '00000008')") == [(0,)]
    assert linhas(saida, "SELECT count(*) FROM {c} WHERE cnpj LIKE '12ABC345%'") == [(1,)]


def test_tira_cpf_do_nome_e_corrige_celular(base):
    saida, _ = base
    assert linhas(saida, "SELECT razao, fone1 FROM {v} WHERE cnpj LIKE '00000005%'") == [("LOJA LTDA", "11988887777")]


def test_telefone_repetido_e_de_contador(base):
    saida, _ = base
    assert linhas(saida, "SELECT bool_and(fone_contador) FROM {v} WHERE fone1 = '1122221111'") == [(True,)]
    assert linhas(saida, "SELECT bool_or(fone_contador) FROM {v} WHERE fone1 = '1133334444'") == [(False,)]


def test_uf_e_a_do_municipio(base):
    saida, _ = base
    assert linhas(saida, "SELECT DISTINCT uf FROM {c}") == [("SP",)]


def test_portas_zeradas(base):
    saida, _ = base
    p = receita.portas(receita.conectar("1GB"), str(saida / "vendaveis.parquet"), str(saida / "classificados.parquet"))
    assert set(p.values()) == {0}


def test_carga_pela_metade_para_antes_de_comecar(brutos, tmp_path):
    with pytest.raises(SystemExit, match="Carga incompleta"):
        receita.processar(brutos, tmp_path / "x", "2026-11")


def test_repetir_nao_refaz(brutos, base, tmp_path, capsys):
    saida, r = base
    capsys.readouterr()
    r2 = receita.processar(brutos, saida, "2026-11", memoria="1GB", completa=False)
    assert capsys.readouterr().out == "" and r2["brasil"] == r["brasil"]
