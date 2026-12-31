"""Endereços das fontes oficiais. Tudo que o pipeline baixa está aqui."""

from __future__ import annotations

import os
from pathlib import Path

DADOS = Path(os.getenv("GEOMARKET_DADOS", str(Path.home() / "geomarket-dados")))
MES = os.getenv("GEOMARKET_MES", "2026-11")

RECEITA = "https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9"
FTP = "https://ftp.ibge.gov.br"
_CENSO = f"{FTP}/Censos/Censo_Demografico_2022"
_SETOR = f"{_CENSO}/Agregados_por_Setores_Censitarios"
_CNEFE = f"{FTP}/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV"
_POF = f"{FTP}/Orcamentos_Familiares"
_POF24 = f"{_POF}/Pesquisa_de_Orcamentos_Familiares_2024_2025"
_POF17 = f"{_POF}/Pesquisa_de_Orcamentos_Familiares_2017_2018"

UFS: dict[str, str] = {
    "RO": "11", "AC": "12", "AM": "13", "RR": "14", "PA": "15", "AP": "16", "TO": "17",
    "MA": "21", "PI": "22", "CE": "23", "RN": "24", "PB": "25", "PE": "26", "AL": "27", "SE": "28", "BA": "29",
    "MG": "31", "ES": "32", "RJ": "33", "SP": "35", "PR": "41", "SC": "42", "RS": "43",
    "MS": "50", "MT": "51", "GO": "52", "DF": "53",
}  # fmt: skip
UF_POR_CODIGO = {v: k for k, v in UFS.items()}

# Sócios fica de fora de propósito: é dado de pessoa física e nenhuma regra do produto precisa dele.
ARQUIVOS_RECEITA = [
    "Cnaes", "Municipios", "Naturezas", "Motivos", "Simples",
    *[f"Estabelecimentos{i}" for i in range(10)],
    *[f"Empresas{i}" for i in range(10)],
]  # fmt: skip


def receita(mes: str = MES) -> list[tuple[str, Path]]:
    return [(f"{RECEITA}/{mes}/{n}.zip", DADOS / "receita" / mes / f"{n}.zip") for n in ARQUIVOS_RECEITA]


def ibge() -> list[tuple[str, Path]]:
    d = DADOS / "ibge"
    itens = {
        "pof2024": [f"{_POF24}/Microdados/Dados_20261127.zip", f"{_POF24}/Microdados/Tradutores_das_Tabelas.zip",
                    f"{_POF24}/Primeiros_Resultados/xlsx/Unidades_da_Federacao_XLSX.zip"],
        "pof2017": [
            f"{_POF17}/Avaliacao_Nutricional_e_Aquisicao_Alimentar/{n}"
            for n in ("aquisicao_alimentar_por_unidade_da_federacao.xls", "aquisicao_alimentar_por_classe_de_rendimento.xls")
        ],
        "censo": [
            f"{_SETOR}/Agregados_por_Setor_csv/Agregados_por_setores_basico_BR_20260520.zip",
            f"{_CENSO}/Agregados_por_Setores_Censitarios_Rendimento_do_Responsavel/"
            "Agregados_por_setores_renda_responsavel_BR_20260508_csv.zip",
            f"{_SETOR}/malha_com_atributos/setores/gpkg/BR/BR_setores_CD2022.gpkg",
            f"{_CENSO}/Microdados_e_Areas_de_Ponderacao/Areas_de_Ponderacao/tabelas_xlsx_20261123.zip",
        ],
        "populacao": [f"{FTP}/Estimativas_de_Populacao/Estimativas_2026/POP2026_20261029.xlsx"],
        "cnefe": [f"{_CNEFE}/UF/{c}_{uf}.zip" for uf, c in UFS.items()],
    }
    composicao = (f"{_CENSO}/Microdados_e_Areas_de_Ponderacao/Documentacao/%c3%81reas%20de%20pondera%c3%a7%c3%a3o/"
                  "Composi%c3%a7%c3%a3o%20das%20%c3%81reas%20de%20Pondera%c3%a7%c3%a3o.xlsx")
    return [(composicao, d / "censo" / "composicao_ap.xlsx")] + [(u, d / pasta / u.split("/")[-1]) for pasta, us in itens.items() for u in us]


def meses_da_receita() -> list[str]:
    """Meses em que todos os arquivos que usamos já estão no portal, do mais antigo ao mais novo."""
    import re

    import requests

    def pasta(caminho: str) -> str:
        r = requests.request("PROPFIND", f"{RECEITA}/{caminho}", headers={"Depth": "1"}, timeout=120)
        r.raise_for_status()
        return r.text

    meses = sorted(set(re.findall(r"/(\d{4}-\d{2})/</d:href>", pasta(""))))
    while meses:
        achados = set(re.findall(r"/([A-Za-z0-9]+)\.zip</d:href>", pasta(f"{meses[-1]}/")))
        if achados >= set(ARQUIVOS_RECEITA):
            return meses
        meses.pop()
    return []
