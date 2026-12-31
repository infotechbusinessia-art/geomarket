#!/usr/bin/env python3
"""Gera os dados que o portal usa, a partir da carga já publicada.

  apps/web/public/dados/contagens.json  contagens por cidade e atividade (público, agregado)
  apps/web/public/dados/bairros.json    contagens por bairro (público, agregado)
  apps/web/public/dados/mapa-sp.json    contorno dos municípios (público)
  data/private/<versão>/carga.sql       vitrine mascarada + dados de entrega para o D1 (privado)

Uso: PYTHONPATH=. python3 scripts/gerar_dados_site.py --version 2026-11-real
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, Iterable, List

ROOT = Path(__file__).resolve().parents[1]
REF = ROOT / "data" / "ref"
SAIDA = ROOT / "apps" / "web" / "public" / "dados"

CPF = re.compile(r"(?<!\d)(\d{3}\.?\d{3}\.?\d{3}-?\d{2})(?!\d)")
LINHAS_POR_INSERT = 80

# Posições de cada contagem em contagens.json
PJ, EI, MEI, TELEFONE, EMAIL = range(5)


def ler_ref(nome: str) -> Any:
    return json.loads((REF / nome).read_text(encoding="utf-8"))


def telefone_normalizado(bruto: str) -> str:
    """DDD + número só com dígitos, ou vazio se não for um telefone possível."""
    digitos = re.sub(r"\D", "", bruto or "").lstrip("0")
    if len(digitos) not in (10, 11) or len(set(digitos[2:])) == 1 or digitos[1] == "0":
        return ""
    return digitos


def email_normalizado(bruto: str) -> str:
    email = (bruto or "").strip().lower()
    return email if re.fullmatch(r"[^\s@;,]+@[^\s@;,]+\.[a-z]{2,}", email) else ""


def sem_cpf(texto: str) -> str:
    return re.sub(r"\s+", " ", CPF.sub("", texto or "")).strip(" -")


def carregar_entregas(versao: str) -> List[Dict[str, Any]]:
    caminho = ROOT / "data" / "private" / versao / "entrega.json"
    if not caminho.exists():
        raise SystemExit(f"Falta {caminho}. Rode antes scripts/publish_public_from_duckdb.py")
    linhas = json.loads(caminho.read_text(encoding="utf-8"))
    for e in linhas:
        e["telefone"] = telefone_normalizado(e["telefone"])
        e["email"] = email_normalizado(e["email"])
        e["razao"] = sem_cpf(e["razao"])
        e["fantasia"] = "" if e["pessoa_natural"] else sem_cpf(e["fantasia"])
        e["telefone_ok"] = bool(e["telefone"])
        e["email_ok"] = bool(e["email"])
        # Porta final antes do D1: pessoa natural nunca leva contato nem número.
        if e["pessoa_natural"] and (
            e["telefone"] or e["email"] or e["numero"] or len(e["cep"]) > 5
        ):
            raise SystemExit(f"Porta Pessoa natural falhou no lead {e['lead_id']}")
    return linhas


def nome_mascarado(e: Dict[str, Any]) -> str:
    if e["pessoa_natural"]:
        return "Empresário individual"
    nome = e["fantasia"] or e["razao"]
    return f"{nome[: max(2, int(len(nome) * 0.4))].rstrip()}•••" if nome else "Nome na entrega"


def cnpj_mascarado(cnpj: str) -> str:
    return f"{cnpj[:2]}.•••.•••/{cnpj[8:12]}-••"


def gerar_contagens(versao: str, uf: str, entregas: List[Dict[str, Any]]) -> Dict[str, Any]:
    from scripts.gerar_metricas_admin import classificar_ativos
    from src.cnpj_etl.transformers.lgpd_filter import LGPDFilter

    municipios, cnae = ler_ref("municipios_sp.json"), ler_ref("cnae.json")
    cont: Dict[str, Dict[str, List[int]]] = defaultdict(lambda: defaultdict(lambda: [0] * 5))

    for e in entregas:
        c = cont[str(int(e["municipio"]))][e["cnae"]]
        c[EI if e["pessoa_natural"] else PJ] += 1
        c[TELEFONE] += e["telefone_ok"]
        c[EMAIL] += e["email_ok"]

    ano, mes = versao.replace("-real", "").split("-")[:2]
    lgpd = LGPDFilter(data_referencia=f"{ano}{mes}28")
    for _, mun, atividade, tipo in classificar_ativos(ROOT / "data" / "raw" / versao, lgpd, uf):
        if tipo == "mei":
            cont[str(int(mun))][atividade][MEI] += 1

    usadas = {a for por in cont.values() for a in por}
    return {
        "versao": versao,
        "competencia": f"{ano}-{mes}",
        "uf": uf,
        "colunas": ["pj", "ei", "mei", "telefone", "email"],
        "divisoes": {d: cnae["divisoes"][d] for d in sorted({a[:2] for a in usadas})},
        "atividades": {a: cnae["subclasses"][a] for a in sorted(usadas)},
        "cidades": {
            m: [municipios[m]["nome"], municipios[m]["slug"]] for m in sorted(cont, key=int)
        },
        "sem_dados": sorted(v["nome"] for m, v in municipios.items() if m not in cont),
        "contagens": {
            m: {a: cont[m][a] for a in sorted(cont[m])} for m in sorted(cont, key=int)
        },
    }


def gerar_bairros(entregas: List[Dict[str, Any]]) -> Dict[str, Any]:
    """cidade -> bairro -> divisão CNAE -> [pj, ei]"""
    saida: Dict[str, Dict[str, Dict[str, List[int]]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(lambda: [0, 0]))
    )
    for e in entregas:
        bairro = e["bairro"].strip()
        if bairro and not bairro.isdigit():
            saida[str(int(e["municipio"]))][bairro][e["cnae"][:2]][int(e["pessoa_natural"])] += 1
    return saida


def gerar_mapa() -> Dict[str, Any]:
    municipios, malha = ler_ref("municipios_sp.json"), ler_ref("malha_sp.json")
    return {
        "largura": malha["largura"],
        "altura": malha["altura"],
        "municipios": [
            [int(tom), m["nome"], *(malha["municipios"][m["ibge"]][k] for k in ("x", "y", "d"))]
            for tom, m in sorted(municipios.items(), key=lambda kv: int(kv[0]))
        ],
    }


def sql(v: Any) -> str:
    if v is None or v == "":
        return "NULL"
    if isinstance(v, bool):
        return str(int(v))
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def inserts(tabela: str, colunas: List[str], linhas: Iterable[List[Any]]) -> Iterable[str]:
    linhas = list(linhas)
    for i in range(0, len(linhas), LINHAS_POR_INSERT):
        valores = ",\n".join(f"({', '.join(map(sql, l))})" for l in linhas[i : i + LINHAS_POR_INSERT])
        yield f"INSERT INTO {tabela} ({', '.join(colunas)}) VALUES\n{valores};"


def gerar_sql(entregas: List[Dict[str, Any]], metricas: Dict[str, Any], uf: str) -> str:
    """As tabelas da carga são recriadas: tudo nelas vem deste arquivo, nada é do cliente."""
    municipios, atividades = ler_ref("municipios_sp.json"), ler_ref("cnae.json")["subclasses"]
    partes = [
        "DROP TABLE IF EXISTS vitrine_lead;",
        "DROP TABLE IF EXISTS entrega_lead;",
        """CREATE TABLE vitrine_lead (
  lead_id INTEGER PRIMARY KEY,
  cnpj_mascara TEXT NOT NULL,
  nome_mascara TEXT NOT NULL,
  uf TEXT NOT NULL,
  municipio INTEGER NOT NULL,
  cidade TEXT NOT NULL,
  bairro TEXT,
  cnae TEXT NOT NULL,
  atividade TEXT NOT NULL,
  divisao TEXT NOT NULL,
  porte TEXT,
  abertura TEXT,
  pessoa_natural INTEGER NOT NULL,
  tem_telefone INTEGER NOT NULL,
  tem_email INTEGER NOT NULL,
  oculto INTEGER NOT NULL DEFAULT 0
);""",
        """CREATE TABLE entrega_lead (
  lead_id INTEGER PRIMARY KEY,
  cnpj TEXT NOT NULL UNIQUE,
  razao TEXT,
  fantasia TEXT,
  telefone TEXT,
  email TEXT,
  logradouro TEXT,
  numero TEXT,
  cep TEXT,
  CHECK (length(cnpj) = 14)
);""",
        *inserts(
            "vitrine_lead",
            [
                "lead_id", "cnpj_mascara", "nome_mascara", "uf", "municipio", "cidade",
                "bairro", "cnae", "atividade", "divisao", "porte", "abertura", "pessoa_natural", "tem_telefone", "tem_email",
            ],
            (
                [
                    e["lead_id"], cnpj_mascarado(e["cnpj_completo"]), nome_mascarado(e), uf,
                    int(e["municipio"]), municipios[str(int(e["municipio"]))]["nome"],
                    e["bairro"].strip(), e["cnae"], atividades[e["cnae"]], e["cnae"][:2], e["porte"],
                    e["abertura"], e["pessoa_natural"], e["telefone_ok"], e["email_ok"],
                ]
                for e in entregas
            ),
        ),
        *inserts(
            "entrega_lead",
            ["lead_id", "cnpj", "razao", "fantasia", "telefone", "email", "logradouro", "numero", "cep"],
            (
                [
                    e["lead_id"], e["cnpj_completo"],
                    "EMPRESARIO INDIVIDUAL" if e["pessoa_natural"] else e["razao"],
                    e["fantasia"], e["telefone"], e["email"], e["logradouro"], e["numero"], e["cep"],
                ]
                for e in entregas
            ),
        ),
        "CREATE INDEX vitrine_busca ON vitrine_lead (divisao, municipio);",
        # Quem pediu para sair continua fora depois de cada nova carga.
        "UPDATE vitrine_lead SET oculto = 1 WHERE lead_id IN "
        "(SELECT e.lead_id FROM entrega_lead e JOIN optout o ON o.cnpj = e.cnpj);",
        "DELETE FROM metrica_carga;",
        "INSERT INTO metrica_carga (versao, competencia, gerado_em, payload_json) VALUES "
        f"({sql(metricas['carga']['versao'])}, {sql(metricas['carga']['receita_competencia'])}, "
        f"{sql(metricas['gerado_em'])}, {sql(json.dumps(metricas, ensure_ascii=False))});",
    ]
    return "\n".join(partes) + "\n"


def salvar_publico(nome: str, dados: Any) -> None:
    alvo = SAIDA / nome
    texto = json.dumps(dados, ensure_ascii=False, separators=(",", ":"))
    alvo.write_text(texto + "\n", encoding="utf-8")
    print(f"{alvo.relative_to(ROOT)}: {len(texto) // 1024} KB, {len(gzip.compress(texto.encode())) // 1024} KB gzip")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", default="2026-11-real")
    ap.add_argument("--uf", default="SP")
    args = ap.parse_args()

    entregas = carregar_entregas(args.version)
    contagens = gerar_contagens(args.version, args.uf, entregas)
    SAIDA.mkdir(parents=True, exist_ok=True)
    salvar_publico("contagens.json", contagens)
    salvar_publico("bairros.json", gerar_bairros(entregas))
    salvar_publico("mapa-sp.json", gerar_mapa())

    metricas = json.loads(
        (ROOT / "data" / "public" / "v" / args.version / "metrics.json").read_text(encoding="utf-8")
    )
    carga = gerar_sql(entregas, metricas, args.uf)
    # Data e hora de geração não contam como mudança de dados.
    sem_datas = re.sub(r"\d{4}-\d{2}-\d{2}(T[\d:.+]+)?", "", carga)
    impressao = hashlib.sha256(sem_datas.encode("utf-8")).hexdigest()[:16]
    carga += (
        "INSERT INTO carga_aplicada (id, impressao, versao) VALUES "
        f"(1, '{impressao}', {sql(args.version)}) "
        "ON CONFLICT (id) DO UPDATE SET impressao = excluded.impressao, versao = excluded.versao;\n"
    )
    destino = ROOT / "data" / "private" / args.version
    (destino / "carga.sql").write_text(carga, encoding="utf-8")
    (destino / "carga.impressao").write_text(impressao, encoding="utf-8")

    soma = [sum(c[i] for por in contagens["contagens"].values() for c in por.values()) for i in range(5)]
    print(f"carga.sql: {len(carga) // 1024} KB, impressão {impressao}")
    print("totais", dict(zip(contagens["colunas"], soma)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
