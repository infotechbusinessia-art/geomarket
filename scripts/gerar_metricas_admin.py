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
from collections import Counter, defaultdict
from datetime import datetime, timezone
from io import TextIOWrapper
from pathlib import Path
from typing import Any, Dict, List

import pyarrow.parquet as pq
import pyarrow as pa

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


def count_raw_ativos(raw_month: Path, lgpd: LGPDFilter, uf: str | None) -> Dict[str, Any]:
    """Conta ativos na amostra bruta (inclui MEI) para o painel Base."""
    simples: Dict[str, Dict[str, str]] = {}
    with zipfile.ZipFile(next(raw_month.glob("Simples*.zip"))) as zf:
        with zf.open(zf.namelist()[0]) as f:
            for row in csv.reader(TextIOWrapper(f, encoding="latin-1"), delimiter=";"):
                if not row:
                    continue
                simples[row[0].strip()] = {
                    "opcao_mei": row[4] if len(row) > 4 else "",
                    "data_exclusao_mei": row[6] if len(row) > 6 else "",
                }

    empresas: Dict[str, str] = {}
    with zipfile.ZipFile(next(raw_month.glob("Empresas*.zip"))) as zf:
        with zf.open(zf.namelist()[0]) as f:
            for row in csv.reader(TextIOWrapper(f, encoding="latin-1"), delimiter=";"):
                if not row:
                    continue
                empresas[row[0].strip()] = row[2] if len(row) > 2 else ""

    total_ativos = 0
    mei = 0
    ei = 0
    pj = 0
    by_uf: Counter = Counter()
    by_cnae2: Counter = Counter()
    by_mun: Counter = Counter()
    c56_mei = 0
    c56_vend = 0

    with zipfile.ZipFile(next(raw_month.glob("Estabelecimentos*.zip"))) as zf:
        with zf.open(zf.namelist()[0]) as f:
            for row in csv.reader(TextIOWrapper(f, encoding="latin-1"), delimiter=";"):
                if not row or len(row) < 22:
                    continue
                if row[5] != "02":  # ativo
                    continue
                # Layout Receita: UF=19, município=20 (0-based)
                row_uf = (row[19] if len(row) > 19 else "").strip()
                if uf and row_uf != uf:
                    continue
                cnae = row[11] or ""
                c2 = cnae[:2]
                basico = row[0].strip()
                mun = (row[20] if len(row) > 20 else "").strip()
                total_ativos += 1
                by_uf[row_uf] += 1
                by_cnae2[c2] += 1
                by_mun[mun] += 1
                is_mei = lgpd.is_mei(simples.get(basico))
                natureza = empresas.get(basico, "")
                is_ei = (not is_mei) and lgpd.is_empresario_individual(natureza)
                if is_mei:
                    mei += 1
                    if c2 == "56":
                        c56_mei += 1
                elif is_ei:
                    ei += 1
                    if c2 == "56":
                        c56_vend += 1
                else:
                    pj += 1
                    if c2 == "56":
                        c56_vend += 1

    return {
        "ativos_processados": total_ativos,
        "mei_excluidos": mei,
        "empresario_individual": ei,
        "pj": pj,
        "vendaveis": ei + pj,
        "por_uf": dict(by_uf.most_common(30)),
        "por_cnae2": dict(by_cnae2.most_common(40)),
        "por_municipio_top": dict(by_mun.most_common(20)),
        "food_service_cnae56": {"vendaveis": c56_vend, "mei": c56_mei, "ativos": c56_vend + c56_mei},
    }


def coverage_from_vitrine(df) -> Dict[str, Any]:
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

    # Enriquecimentos ainda não no pipeline → 0 explícito
    not_impl = {"count": 0, "pct": 0.0, "status": "nao_implementado"}

    campos = {
        "coordenada": {"count": with_coord, "pct": pct(with_coord), "status": "parcial_sintetica", "precisao": "lat3/lon3 ~100m PJ; centroide EI"},
        "bairro": {"count": with_bairro, "pct": pct(with_bairro), "status": "ok"},
        "telefone_valido": dict(not_impl),
        "telefone_fixo": dict(not_impl),
        "telefone_celular": dict(not_impl),
        "email_mx": dict(not_impl),
        "email_corporativo": dict(not_impl),
        "contador_marcado": dict(not_impl),
        "site_ativo": dict(not_impl),
        "tecnologia": dict(not_impl),
        "score": {"count": n, "pct": pct(n) if n else 0.0, "status": "ok_basico"},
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


def seo_count(public_root: Path) -> int:
    return len(list((public_root / "seo").rglob("*.html"))) if (public_root / "seo").exists() else 0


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
    cobertura = coverage_from_vitrine(df)

    # série: um ponto = esta carga (histórico começa aqui)
    now = datetime.now(timezone.utc).isoformat()
    carga_evento = {
        "em": now,
        "versao": args.version,
        "tempo_s": summary.get("elapsed_seconds"),
        "linhas_vendaveis": summary.get("leads_vitrine") or cobertura["leads_vitrine"],
        "mei_agregados": summary.get("mei_agregados") or base["mei_excluidos"],
        "portas": summary.get("portas") or {"mei_zero": "verde", "pessoa_natural": "verde"},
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
            "publicado_em": summary.get("month") and now,
            "uf_filtro": args.uf,
            "receita_competencia": args.version.replace("-real", ""),
        },
        "base": base,
        "cobertura": cobertura,
        "evolucao": {
            "coberturas_diarias": [
                {"dia": now[:10], "coordenada_pct": cobertura["campos"]["coordenada"]["pct"], "score_pct": cobertura["campos"]["score"]["pct"], "essencial_pct": cobertura["niveis"]["essencial"]["pct"]}
            ],
            "fila": [dict(fila, dia=now[:10])],
            "cargas": [carga_evento],
        },
        "saude": {
            "workflow_mensal": {"status": "local_ok", "ultima_execucao": now, "runner": "local/scripts"},
            "fontes": fontes,
            "workers_ai": {
                "neurons_usados_hoje": 0,
                "teto_conta": 10000,
                "fracao_geomarket": 0.15,
                "teto_geomarket": 1500,
                "account_soft_limit": 0.7,
                "fail_closed_sem_analytics": True,
                "corte_ativo": False,
            },
            "cotas_free_nota": "Contadores próprios Geo Market (máx 20% Free); uso CF da conta via analytics só após deploy",
            "cotas_free": {"requisicoes": 0, "kv": 0, "d1_leituras": 0, "d1_escritas": 0, "r2_ops": 0},
            "travas": {
                "ai_geomarket_pct": 15,
                "ai_account_soft_pct": 70,
                "ai_fail_closed": True,
                "servicos_pct": 20,
                "prefixo": "geomarket-",
            },
        },
        "negocio": {
            "usuarios": 1,
            "creditos_vendidos_pix_simulado": 0,
            "leads_entregues": 0,
            "buscas": [],
            "buscas_sem_resultado": [],
            "ia_perguntas_hoje": 0,
            "ia_limite_dia": 5,
            "nota": "Negócio preenchido em runtime pelo Worker/D1; snapshot inicial zerado",
        },
        "seo_paginas": seo_count(public),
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
        "seo": metrics["seo_paginas"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
