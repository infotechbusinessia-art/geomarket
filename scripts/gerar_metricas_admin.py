#!/usr/bin/env python3
"""Gera metrics.json (e snapshot para D1) a partir dos artefatos públicos + ZIPs da carga.

Nada inventado: só contagens derivadas dos arquivos. Campos de enriquecimento
ainda não produzidos pelo pipeline aparecem com cobertura 0 e status 'nao_implementado'.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import zipfile
from collections import Counter
from datetime import datetime, timezone
from io import TextIOWrapper
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

import pyarrow.parquet as pq
import pyarrow as pa

from scripts.gerar_dados_site import carregar_entregas
from src.cnpj_etl.transformers.lgpd_filter import LGPDFilter


def _s(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v != v:
        return ""
    return str(v)


def load_vitrine(version_dir: Path) -> Any:
    parts = sorted(version_dir.glob("vitrine/**/*.parquet"))
    if not parts:
        raise SystemExit(f"Sem vitrine em {version_dir}")
    return pa.concat_tables([pq.read_table(p) for p in parts]).to_pandas()


def linhas_dos_zips(raw_month: Path, prefixo: str) -> Iterator[List[str]]:
    """Percorre todos os ZIPs do tipo (a carga completa da Receita vem em 10 partes)."""
    zips = sorted(raw_month.glob(f"{prefixo}*.zip"))
    if not zips:
        raise SystemExit(f"Nenhum {prefixo}*.zip em {raw_month}")
    for caminho in zips:
        with zipfile.ZipFile(caminho) as zf, zf.open(zf.namelist()[0]) as f:
            for row in csv.reader(TextIOWrapper(f, encoding="latin-1"), delimiter=";"):
                if row:
                    yield row


def classificar_ativos(
    raw_month: Path, lgpd: LGPDFilter, uf: str | None
) -> Iterator[Tuple[str, str, str, str]]:
    """Gera (uf, município TOM, cnae, tipo) de cada estabelecimento ativo; tipo = mei | ei | pj."""
    simples: Dict[str, Dict[str, str]] = {
        row[0].strip(): {
            "opcao_mei": row[4] if len(row) > 4 else "",
            "data_exclusao_mei": row[6] if len(row) > 6 else "",
        }
        for row in linhas_dos_zips(raw_month, "Simples")
    }
    natureza = {
        row[0].strip(): row[2] if len(row) > 2 else ""
        for row in linhas_dos_zips(raw_month, "Empresas")
    }
    for row in linhas_dos_zips(raw_month, "Estabelecimentos"):
        # Layout da Receita (base 0): situação=5, cnae=11, UF=19, município=20
        if len(row) < 22 or row[5] != "02":
            continue
        row_uf = row[19].strip()
        if uf and row_uf != uf:
            continue
        basico = row[0].strip()
        if lgpd.is_mei(simples.get(basico)):
            tipo = "mei"
        elif lgpd.is_empresario_individual(natureza.get(basico, "")):
            tipo = "ei"
        else:
            tipo = "pj"
        yield row_uf, row[20].strip(), row[11] or "", tipo


def count_raw_ativos(raw_month: Path, lgpd: LGPDFilter, uf: str | None) -> Dict[str, Any]:
    """Conta ativos na carga bruta (inclui MEI) para o painel Base."""
    tipos: Counter = Counter()
    by_uf: Counter = Counter()
    by_cnae2: Counter = Counter()
    by_mun: Counter = Counter()
    alimentacao: Counter = Counter()
    for row_uf, mun, cnae, tipo in classificar_ativos(raw_month, lgpd, uf):
        tipos[tipo] += 1
        by_uf[row_uf] += 1
        by_cnae2[cnae[:2]] += 1
        by_mun[mun] += 1
        if cnae[:2] == "56":
            alimentacao[tipo] += 1
    return {
        "ativos_processados": sum(tipos.values()),
        "mei_excluidos": tipos["mei"],
        "empresario_individual": tipos["ei"],
        "pj": tipos["pj"],
        "vendaveis": tipos["ei"] + tipos["pj"],
        "por_uf": dict(by_uf.most_common(30)),
        "por_cnae2": dict(by_cnae2.most_common(40)),
        "por_municipio_top": dict(by_mun.most_common(20)),
        "food_service_cnae56": {
            "vendaveis": alimentacao["ei"] + alimentacao["pj"],
            "mei": alimentacao["mei"],
            "ativos": sum(alimentacao.values()),
        },
    }


def coverage_from_vitrine(df, entregas: List[Dict[str, Any]]) -> Dict[str, Any]:
    n = len(df)
    def pct(k: int) -> float:
        return round(100.0 * k / n, 2) if n else 0.0

    # Campos existentes na vitrine
    with_coord = int(((df["lat3"].notna()) & (df["lon3"].notna())).sum()) if n else 0
    with_bairro = int((df["bairro"].astype(str).str.len() > 0).sum()) if n else 0
    pn = int(df["pessoa_natural"].sum()) if n else 0
    # Níveis: bit 0 essencial
    niveis = df["niveis"].astype(int) if n else []
    essencial = int(((niveis & 1) == 1).sum()) if n else 0
    completo = int(((niveis & 2) == 2).sum()) if n else 0
    vertical = int(((niveis & 4) == 4).sum()) if n else 0

    com_telefone = sum(1 for e in entregas if e["telefone_ok"])
    com_email = sum(1 for e in entregas if e["email_ok"])

    # Enriquecimentos ainda não no pipeline → 0 explícito
    not_impl = {"count": 0, "pct": 0.0, "status": "nao_implementado"}

    campos = {
        "coordenada": {"count": with_coord, "pct": pct(with_coord), "status": "ok" if with_coord else "nao_implementado"},
        "bairro": {"count": with_bairro, "pct": pct(with_bairro), "status": "ok"},
        "telefone_informado": {"count": com_telefone, "pct": pct(com_telefone), "status": "sem_validacao"},
        "email_informado": {"count": com_email, "pct": pct(com_email), "status": "sem_validacao"},
        "telefone_valido": dict(not_impl),
        "telefone_fixo": dict(not_impl),
        "telefone_celular": dict(not_impl),
        "email_mx": dict(not_impl),
        "email_corporativo": dict(not_impl),
        "contador_marcado": dict(not_impl),
        "site_ativo": dict(not_impl),
        "tecnologia": dict(not_impl),
        # O publicador ainda grava 70 para todos: não é um score calculado.
        "score": dict(not_impl),
        "pgfn": dict(not_impl),
        "ceis_cnep": dict(not_impl),
        "vertical": dict(not_impl),
        "reputacao_consumidor_gov": dict(not_impl),
        "reputacao_instagram": dict(not_impl),
        "reputacao_maps": dict(not_impl),
        "reputacao_reclame_aqui": dict(not_impl),
        "reputacao_site": dict(not_impl),
    }

    return {
        "leads_vitrine": n,
        "pessoa_natural": pn,
        "pj": n - pn,
        "niveis": {
            "essencial": {"count": essencial, "pct": pct(essencial)},
            "completo": {"count": completo, "pct": pct(completo)},
            "vertical": {"count": vertical, "pct": pct(vertical)},
        },
        "campos": campos,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", default="2026-11-real")
    ap.add_argument("--public-dir", default="data/public")
    ap.add_argument("--raw-dir", default="data/raw")
    ap.add_argument("--uf", default="SP")
    args = ap.parse_args()

    public = Path(args.public_dir)
    version_dir = public / "v" / args.version
    raw_month = Path(args.raw_dir) / args.version
    summary_path = version_dir / "publish_summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8")) if summary_path.exists() else {}

    # data_ref do mês
    parts = args.version.replace("-real", "").split("-")
    data_ref = f"{parts[0]}{parts[1]}28" if len(parts) >= 2 else None
    lgpd = LGPDFilter(data_referencia=data_ref)

    df = load_vitrine(version_dir)
    base = count_raw_ativos(raw_month, lgpd, args.uf)
    cobertura = coverage_from_vitrine(df, carregar_entregas(args.version))

    # série: um ponto = esta carga (histórico começa aqui)
    now = datetime.now(timezone.utc).isoformat()
    carga_evento = {
        "em": now,
        "versao": args.version,
        "tempo_s": summary.get("elapsed_seconds"),
        "linhas_vendaveis": summary.get("leads_vitrine") or cobertura["leads_vitrine"],
        "mei_agregados": summary.get("mei_agregados") or base["mei_excluidos"],
        "portas": summary.get("portas") or {"mei_zero": "nao_verificado", "pessoa_natural": "nao_verificado"},
        "arquivos": summary.get("arquivos"),
        "max_file_bytes": summary.get("max_file_bytes"),
    }

    # fila enriquecimento (ainda vazia de jobs reais — zeros honestos)
    fila = {
        "pendentes": 0,
        "processados": 0,
        "erro": 0,
        "idade_media_dias": None,
        "nota": "Fila de enrichers Completo/Vertical ainda sem jobs persistidos nesta carga",
    }

    fontes = {
        "consumidor_gov": {"ligado": True, "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": None},
        "instagram_graph": {"ligado": False, "motivo": "sem INSTAGRAM_GRAPH_TOKEN", "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": 0},
        "site_proprio": {"ligado": True, "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": 100},
        "google_maps_scrape": {"ligado": False, "motivo": "SCRAPE_GOOGLE_MAPS!=true", "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": 50},
        "reclame_aqui_scrape": {"ligado": False, "motivo": "SCRAPE_RECLAME_AQUI!=true", "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": 50},
        "instagram_scrape": {"ligado": False, "motivo": "SCRAPE_INSTAGRAM!=true", "ultimo_sucesso": None, "bloqueios_429": 0, "limite_diario_usado": 0, "limite_diario": 30},
    }

    metrics = {
        "schema": 1,
        "gerado_em": now,
        "carga": {
            "versao": args.version,
            "fonte": "Receita Federal — amostra SP",
                        "uf_filtro": args.uf,
            "receita_competencia": args.version.replace("-real", ""),
        },
        "base": base,
        "cobertura": cobertura,
        "evolucao": {
            "coberturas_diarias": [
                {"dia": now[:10], "telefone_pct": cobertura["campos"]["telefone_informado"]["pct"], "email_pct": cobertura["campos"]["email_informado"]["pct"], "essencial_pct": cobertura["niveis"]["essencial"]["pct"]}
            ],
            "fila": [dict(fila, dia=now[:10])],
            "cargas": [carga_evento],
        },
        # Consumo, cotas, usuários e vendas vêm do D1 na hora da consulta (apps/api/src/admin).
        "saude": {
            "workflow_mensal": {
                "status": "nunca_executado",
                "ultima_execucao": None,
                "nota": "Esta carga foi gerada manualmente a partir dos ZIPs da amostra",
            },
            "fontes": fontes,
        },
        "portas": carga_evento["portas"],
    }

    out = version_dir / "metrics.json"
    out.write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    # também em current para o admin local
    (public / "metrics-current.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "wrote": str(out),
        "ativos": base["ativos_processados"],
        "vendaveis": base["vendaveis"],
        "mei": base["mei_excluidos"],
        "vitrine": cobertura["leads_vitrine"],
        "cnae56_vend": base["food_service_cnae56"]["vendaveis"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
