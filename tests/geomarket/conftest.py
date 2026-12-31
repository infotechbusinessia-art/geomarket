import zipfile

import pytest

ESTAB = '"{b}";"{o}";"{dv}";"1";"{fantasia}";"{sit}";"20200101";"00";"";"";"{ini}";"{cnae}";"";"RUA";"{rua}";"{num}";"";"{bairro}";"{cep}";"{uf}";"{tom}";"{d1}";"{t1}";"";"";"";"";"{email}";"";""'


def dv(c12: str) -> str:
    saida = ""
    for pesos in ([5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]):
        soma = sum((ord(c) - 48) * p for c, p in zip(c12 + saida, pesos))
        saida += str(0 if soma % 11 < 2 else 11 - soma % 11)
    return saida


def montar_brutos(tmp_path):
    """Receita em miniatura, com os casos que já deram problema: MEI, pessoa natural, CPF no nome, aspas, bytes ruins."""
    pasta = tmp_path / "brutos"
    pasta.mkdir()
    linhas, empresas = [], []

    def add(basico, natureza="2062", razao="EMPRESA {}", **k):
        c = dict(b=basico, o="0001", sit="02", fantasia="", ini="20150310", cnae="5611201", rua="DAS FLORES", num="10", bairro="CENTRO",
                 cep="01001000", uf="SP", tom="7107", d1="11", t1="33334444", email="contato@empresa.com.br") | k  # fmt: skip
        linhas.append(ESTAB.format(dv=k.get("dv_") or dv(basico + c["o"]), **{x: y for x, y in c.items() if x != "dv_"}))
        empresas.append(f'"{basico}";"{razao.format(basico)}";"{natureza}";"49";"1000,00";"01";""')

    add("00000001", razao="PADARIA BOA LTDA", fantasia="PAO QUENTE")
    add("00000002", natureza="2135", razao="JOAO DA SILVA 12345678909", email="joao@gmail.com")  # pessoa natural
    add("00000003", natureza="2135", razao="MARIA MEI 98765432100")  # MEI ativo
    add("00000004", natureza="2135", razao="EX MEI")  # MEI já encerrado: é pessoa natural vendável sem contato
    add("00000005", razao="LOJA 123.456.789-09 LTDA", t1="988887777", fantasia="FALA ""BAIXO""", uf="SC")  # UF não bate com o município
    add("00000006", sit="08")  # baixada
    add("00000007", dv_="99")  # dígito errado
    add("12ABC345", razao="ALFANUMERICA SA", num="S/N")
    add("00000008", uf="EX")
    add("00000009", razao="QUEBRA\nDE LINHA LTDA", rua="RUIM\x81\x8f", natureza="4120")
    for i in range(12):  # mesmo telefone em doze empresas: contador
        add(f"0000010{i:x}".upper().replace("A", "0").replace("B", "0")[:8] if i < 10 else f"000002{i}", t1="22221111", num="99999", rua="SEM MAPA")

    empresas.append(empresas[0])  # a Receita repete algumas linhas de empresa

    simples = ['"00000003";"S";"20180101";"";"S";"20180101";""', '"00000004";"S";"20180101";"";"S";"20180101";"20200101"']
    for nome, dados in (("Estabelecimentos0", linhas), ("Empresas0", empresas), ("Simples", simples)):
        with zipfile.ZipFile(pasta / f"{nome}.zip", "w") as z:
            z.writestr(f"{nome}.CSV", ("\n".join(dados) + "\n").encode("latin-1"))
    return pasta


@pytest.fixture
def brutos(tmp_path):
    return montar_brutos(tmp_path)
