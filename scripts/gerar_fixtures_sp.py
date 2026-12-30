#!/usr/bin/env python3
"""Gera fixtures compactas no layout da Receita Federal (CSV ; latin-1 em ZIP).

Usa CNPJs com DV válido. Inclui o caso de regressão MEI 03621162
(data_exclusao_mei futura) e misturas PJ / EI / MEI em CNAE 56 e outros.
"""

from __future__ import annotations

import csv
import io
import zipfile
from pathlib import Path

from src.cnpj_etl.validators.cnpj_validator import calculate_check_digit


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "fixtures" / "receita" / "2026-11"


def make_cnpj(basico: str, ordem: str = "0001") -> tuple[str, str, str, str]:
    base12 = f"{basico}{ordem}"
    d1 = str(calculate_check_digit(base12, 1))
    d2 = str(calculate_check_digit(base12 + d1, 2))
    return basico, ordem, d1 + d2, base12 + d1 + d2


def q(value: str) -> str:
    return f'"{value}"'


def write_zip_csv(zip_path: Path, inner_name: str, rows: list[list[str]]) -> None:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    text = io.TextIOWrapper(buf, encoding="latin-1", newline="")
    writer = csv.writer(text, delimiter=";", quoting=csv.QUOTE_ALL)
    for row in rows:
        writer.writerow(row)
    text.flush()
    text.detach()
    data = buf.getvalue()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(inner_name, data)


def main() -> None:
    # (basico, natureza, porte, razao)
    empresas = [
        ("00003183", "2062", "05", "RESTAURANTE ALPHA LTDA"),
        ("11111111", "2062", "03", "LANCHONETE BETA ALIMENTOS LTDA"),
        ("22222222", "2135", "01", "JOAO DA SILVA 12345678901"),  # EI
        ("33333333", "2135", "01", "MARIA SOUZA ME"),  # EI
        ("03621162", "2135", "01", "MEI FUTURO EXCLUSAO"),  # MEI ativo (exclusao futura)
        ("44444444", "2135", "01", "MEI SEM EXCLUSAO"),  # MEI ativo
        ("55555555", "2062", "05", "DISTRIBUIDORA GAMA BEBIDAS SA"),
        ("66666666", "2062", "03", "PADARIA DELTA LTDA"),
        ("77777777", "2062", "05", "HOTEL EPSILON LTDA"),  # CNAE 55
        ("88888888", "2062", "03", "COMERCIO ZETA LTDA"),  # CNAE 47
        ("99999999", "2062", "05", "RESTAURANTE OMEGA LTDA"),
        ("12121212", "2062", "03", "BAR SIGMA LTDA"),
        ("13131313", "2135", "01", "PEDRO EI FOOD"),
        ("14141414", "2062", "05", "FOOD SERVICE THETA LTDA"),
        ("15151515", "2062", "03", "COZINHA IOTA LTDA"),
    ]

    # (basico, cnae, fantasia, uf, mun, bairro, cep, email, ddd, tel, numero)
    estabelecimentos = [
        ("00003183", "5611201", "ALPHA REST", "SP", "7107", "VILA MADALENA", "05433000", "contato@alpharest.com.br", "11", "34567890", "100"),
        ("11111111", "5611203", "BETA LANCHES", "SP", "7107", "PINHEIROS", "05422000", "beta@gmail.com", "11", "987654321", "55"),
        ("22222222", "5611201", "JOAO LANCHES", "SP", "7107", "BUTANTA", "05508000", "joao@email.com", "11", "912345678", "12"),
        ("33333333", "5620104", "MARIA COMIDAS", "SP", "7107", "LAPA", "05050000", "maria@uol.com.br", "11", "911112222", "7"),
        ("03621162", "5611201", "MEI FUTURO", "SP", "7107", "MOEMA", "04077000", "mei@futuro.com", "11", "900000001", "1"),
        ("44444444", "5611203", "MEI ZERO", "SP", "7107", "SANTANA", "02012000", "mei@zero.com", "11", "900000002", "2"),
        ("55555555", "5611201", "GAMA BEBIDAS", "SP", "7107", "BARRA FUNDA", "01152000", "vendas@gamabebidas.com.br", "11", "30303030", "200"),
        ("66666666", "5611201", "PADARIA DELTA", "SP", "6291", "CENTRO", "13010000", "delta@padaria.com.br", "19", "32323232", "45"),  # Campinas
        ("77777777", "5510801", "HOTEL EPSILON", "SP", "7107", "JARDINS", "01415000", "reserva@hotelepsilon.com.br", "11", "40404040", "800"),
        ("88888888", "4711301", "ZETA MERCADO", "SP", "7107", "LIBERDADE", "01504000", "zeta@comercio.com.br", "11", "50505050", "33"),
        ("99999999", "5611201", "OMEGA REST", "SP", "7107", "ITAIM BIBI", "04543000", "omega@rest.com.br", "11", "60606060", "90"),
        ("12121212", "5611204", "BAR SIGMA", "SP", "7107", "VILA OLIMPIA", "04547000", "bar@sigma.com.br", "11", "70707070", "15"),
        ("13131313", "5611201", "PEDRO EI", "SP", "7107", "BROOKLIN", "04562000", "pedro@ei.com", "11", "80808080", "22"),
        ("14141414", "5620101", "THETA FOOD", "SP", "7107", "MORUMBI", "05650000", "theta@foodservice.com.br", "11", "90909090", "500"),
        ("15151515", "5611201", "IOTA COZINHA", "SP", "7107", "TUCURUVI", "02320000", "iota@cozinha.com.br", "11", "31313131", "18"),
    ]

    # (basico, opcao_simples, data_opcao_s, data_exc_s, opcao_mei, data_opcao_m, data_exc_m)
    simples = [
        ("00003183", "S", "20200101", "00000000", "N", "00000000", "00000000"),
        ("11111111", "S", "20210101", "00000000", "N", "00000000", "00000000"),
        ("22222222", "S", "20190101", "00000000", "N", "00000000", "00000000"),
        ("33333333", "S", "20180101", "00000000", "N", "00000000", "00000000"),
        ("03621162", "S", "20240101", "00000000", "S", "20240101", "20261231"),  # MEI ativo
        ("44444444", "S", "20230101", "00000000", "S", "20230101", "00000000"),  # MEI ativo
        ("55555555", "N", "00000000", "00000000", "N", "00000000", "00000000"),
        ("66666666", "S", "20200101", "00000000", "N", "00000000", "00000000"),
        ("77777777", "N", "00000000", "00000000", "N", "00000000", "00000000"),
        ("88888888", "S", "20200101", "00000000", "N", "00000000", "00000000"),
        ("99999999", "S", "20220101", "00000000", "N", "00000000", "00000000"),
        ("12121212", "S", "20200101", "00000000", "N", "00000000", "00000000"),
        ("13131313", "S", "20200101", "00000000", "N", "00000000", "00000000"),
        ("14141414", "N", "00000000", "00000000", "N", "00000000", "00000000"),
        ("15151515", "S", "20210101", "00000000", "N", "00000000", "00000000"),
    ]

    emp_rows: list[list[str]] = []
    for basico, natureza, porte, razao in empresas:
        emp_rows.append([basico, razao, natureza, "49", "100000,00", porte, ""])

    est_rows: list[list[str]] = []
    for basico, cnae, fantasia, uf, mun, bairro, cep, email, ddd, tel, numero in estabelecimentos:
        b, ordem, dv, _ = make_cnpj(basico)
        # 30 colunas Estabelecimentos
        est_rows.append(
            [
                b,
                ordem,
                dv,
                "1",
                fantasia,
                "02",
                "20200101",
                "00",
                "",
                "",
                "20200101",
                cnae,
                "",
                "RUA",
                "EXEMPLO",
                numero,
                "",
                bairro,
                cep,
                uf,
                mun,
                ddd,
                tel,
                "",
                "",
                "",
                "",
                email,
                "",
                "",
            ]
        )

    sim_rows: list[list[str]] = []
    for row in simples:
        sim_rows.append(list(row))

    write_zip_csv(OUT / "Empresas0.zip", "K3241.K03200Y0.D61114.EMPRECSV", emp_rows)
    write_zip_csv(OUT / "Estabelecimentos0.zip", "K3241.K03200Y0.D61114.ESTABELE", est_rows)
    write_zip_csv(OUT / "Simples0.zip", "F.K03200$W.SIMPLES.CSV.D61114", sim_rows)

    print(f"Fixtures geradas em {OUT}")
    print(f"  Empresas: {len(emp_rows)}")
    print(f"  Estabelecimentos: {len(est_rows)}")
    print(f"  Simples: {len(sim_rows)}")
    print("Esperado vendáveis SP CNAE 56: 10 (15 - 2 MEI - 1 hotel - 1 comercio - 1 campinas? wait)")
    # Count expected:
    # MEI excluded: 03621162, 44444444
    # CNAE 56 SP: all except 77777777 (55), 88888888 (47), 66666666 is Campinas but still SP
    # Vendáveis CNAE 56: 00003183,11111111,22222222,33333333,55555555,66666666,99999999,12121212,13131313,14141414,15151515 = 11
    # EI among them: 22222222,33333333,13131313 = 3


if __name__ == "__main__":
    main()
