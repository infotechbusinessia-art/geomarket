#!/usr/bin/env python3
"""Roda o pipeline nas fixtures/amostra e publica artefatos públicos versionados."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.cnpj_etl.pipeline import CNPJPipeline
from src.cnpj_etl.publisher import PublicArtifactsPublisher
from src.cnpj_etl.transformers.lgpd_filter import LGPDFilter


def _count_mercado_with_mei(
    raw_dir: Path,
    month: str,
    lgpd: LGPDFilter,
    uf_filter: str | None,
    cnae_filter: str | None,
) -> dict[tuple[str, str, str], dict[str, int]]:
    """Conta estabelecimentos ativos por bairro×CNAE, separando MEI (para cubo de mercado)."""
    from dataclasses import asdict

    from src.cnpj_etl.parser import ReceitaParser

    parser = ReceitaParser(chunk_size=5000)
    month_dir = raw_dir / month

    simples_map: dict[str, dict[str, str]] = {}
    for zip_path in month_dir.glob("Simples*.zip"):
        for rec in parser.parse_zip_file(zip_path, "simples"):
            simples_map[rec.cnpj_basico] = {
                "opcao_mei": rec.opcao_mei,
                "data_exclusao_mei": rec.data_exclusao_mei,
            }

    counter: dict[tuple[str, str, str], dict[str, int]] = {}
    for zip_path in month_dir.glob("Estabelecimentos*.zip"):
        for rec in parser.parse_zip_file(zip_path, "estabelecimentos"):
            if rec.situacao_cadastral != "02":
                continue
            if uf_filter and rec.uf != uf_filter:
                continue
            cnae = rec.cnae_fiscal_principal or ""
            if cnae_filter and cnae[:2] != cnae_filter:
                continue
            key = (rec.uf or "SP", rec.bairro or "DESCONHECIDO", cnae[:2] or "00")
            slot = counter.setdefault(key, {"total": 0, "mei": 0, "vendaveis": 0})
            slot["total"] += 1
            if lgpd.is_mei(simples_map.get(rec.cnpj_basico)):
                slot["mei"] += 1
            else:
                slot["vendaveis"] += 1
            _ = asdict(rec)  # mantém tipagem estável do parser
    return counter


def collect_vendaveis_and_mercado(
    pipeline: CNPJPipeline,
    raw_dir: Path,
) -> tuple[list[dict], list[dict], dict]:
    """Extrai linhas vendáveis do DuckDB e agregados de mercado (com MEI) dos ZIPs."""
    db = pipeline.db
    assert db is not None

    rows = db.execute(
        """
        SELECT
          e.*,
          emp.razao_social,
          emp.natureza_juridica,
          emp.porte_empresa,
          s.opcao_mei,
          s.data_exclusao_mei,
          s.opcao_simples
        FROM estabelecimentos e
        JOIN empresas emp ON e.cnpj_basico = emp.cnpj_basico
        LEFT JOIN simples s ON e.cnpj_basico = s.cnpj_basico
        ORDER BY e.cnpj_completo
        """
    ).fetchdf().to_dict(orient="records")

    lgpd = pipeline.lgpd_filter
    vendaveis: list[dict] = []

    def _s(value) -> str:
        if value is None:
            return ""
        if isinstance(value, float) and value != value:  # NaN
            return ""
        return str(value)

    for row in rows:
        simples_data = {
            "opcao_mei": _s(row.get("opcao_mei")),
            "data_exclusao_mei": _s(row.get("data_exclusao_mei")),
            "opcao_simples": _s(row.get("opcao_simples")),
            "data_exclusao_simples": _s(row.get("data_exclusao_simples")),
        }
        empresa_data = {"natureza_juridica": _s(row.get("natureza_juridica"))}

        if lgpd.is_mei(simples_data):
            raise ValueError(
                f"MEI zero gate: {row.get('cnpj_basico')} vazou para a tabela vendável"
            )

        pessoa_natural = lgpd.is_empresario_individual(empresa_data["natureza_juridica"])
        # Normaliza campos string do row antes do filtro
        row_norm = {k: (_s(v) if not isinstance(v, (dict, list)) else v) for k, v in dict(row).items()}
        filtered = lgpd.filter_estabelecimento(row_norm, empresa_data, simples_data)
        if not filtered:
            continue
        if not lgpd.validate_no_mei(_s(row["cnpj_basico"]), simples_data):
            raise ValueError("MEI zero gate failed during publish")
        if not lgpd.validate_no_personal_data(filtered, empresa_data["natureza_juridica"]):
            raise ValueError("Pessoa natural gate failed during publish")

        filtered["pessoa_natural"] = pessoa_natural
        filtered["simples"] = simples_data["opcao_simples"].upper() == "S"
        filtered["natureza_juridica"] = empresa_data["natureza_juridica"]
        filtered["porte_empresa"] = _s(row.get("porte_empresa"))
        filtered["razao_social"] = _s(row.get("razao_social"))
        filtered["mei"] = False
        vendaveis.append(filtered)

    mercado_counter = _count_mercado_with_mei(
        raw_dir,
        pipeline.target_month,
        lgpd,
        pipeline.target_uf,
        pipeline.target_cnae_divisao,
    )
    agregados = [
        {
            "uf": uf,
            "bairro": bairro,
            "cnae2": cnae2,
            "total": vals["total"],
            "mei": vals["mei"],
            "vendaveis": vals["vendaveis"],
        }
        for (uf, bairro, cnae2), vals in mercado_counter.items()
    ]
    stats = {
        "processados": len(rows),
        "vendaveis": len(vendaveis),
        "mei": sum(v["mei"] for v in agregados),
        "mercado_total": sum(v["total"] for v in agregados),
    }
    return vendaveis, agregados, stats


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--month", default="2026-11")
    parser.add_argument("--raw-dir", default=str(ROOT / "fixtures" / "receita"))
    parser.add_argument("--processed-dir", default=str(ROOT / "data" / "public"))
    parser.add_argument("--cache-dir", default=str(ROOT / "data" / "cache"))
    parser.add_argument("--private-dir", default=str(ROOT / "data" / "private"))
    parser.add_argument("--uf", default="SP")
    parser.add_argument("--cnae-divisao", default=None)
    parser.add_argument("--max-memory-mb", type=int, default=2048)
    args = parser.parse_args()

    raw_dir = Path(args.raw_dir)
    month_dir = raw_dir / args.month
    if not month_dir.exists():
        print(f"ERRO: fixtures não encontradas em {month_dir}", file=sys.stderr)
        return 2

    # Pipeline espera raw_dir/month; usamos month real das fixtures
    cache = Path(args.cache_dir)
    cache.mkdir(parents=True, exist_ok=True)
    for old in cache.glob("*.duckdb*"):
        old.unlink()

    t0 = time.perf_counter()
    pipeline = CNPJPipeline(
        base_url="https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9",
        raw_dir=raw_dir,
        processed_dir=Path(args.processed_dir) / "_internal",
        cache_dir=cache,
        target_month=args.month,
        target_uf=args.uf,
        target_cnae_divisao=args.cnae_divisao,
        max_memory_mb=args.max_memory_mb,
    )
    # Roda etapas sem fechar o DuckDB (pipeline.run fecha no finally)
    pipeline._init_database()
    pipeline._load_simples()
    pipeline._load_empresas()
    pipeline._load_and_filter_estabelecimentos()
    vendaveis, agregados, counts = collect_vendaveis_and_mercado(pipeline, raw_dir)
    pipeline.generate_parquet_artifacts()
    pipeline.close()

    public_dir = Path(args.processed_dir)
    if public_dir.exists():
        # limpa só artefatos públicos, preserva _internal se necessário
        for child in public_dir.iterdir():
            if child.name == "_internal":
                continue
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()

    publisher = PublicArtifactsPublisher(public_dir, version=args.month)
    result = publisher.publish_from_rows(vendaveis, agregados)
    elapsed = time.perf_counter() - t0

    summary = {
        "month": args.month,
        "uf": args.uf,
        "cnae_divisao": args.cnae_divisao,
        "elapsed_seconds": round(elapsed, 3),
        "counts": counts,
        "leads_vitrine": result["stats"]["leads_vitrine"],
        "pessoa_natural": result["stats"]["pessoa_natural"],
        "mei_agregados": result["stats"]["mei_agregados"],
        "arquivos": len(result["stats"]["arquivos"]),
        "max_file_bytes": result["stats"]["max_file_bytes"],
        "portas": result["manifest"]["portas"],
    }
    summary_path = public_dir / "v" / args.month / "publish_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    # Dados completos de entrega: fora de data/public, usados só para montar a carga do D1.
    private_dir = Path(args.private_dir) / args.month
    private_dir.mkdir(parents=True, exist_ok=True)
    (private_dir / "entrega.json").write_text(
        json.dumps(publisher.entregas, ensure_ascii=False), encoding="utf-8"
    )

    # Segredo de versão só para dev local — NÃO commitado (vai para .gitignore via data/)
    secret_path = public_dir / "v" / args.month / ".version_secret"
    secret_path.write_text(result["version_secret_hex"], encoding="utf-8")

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
