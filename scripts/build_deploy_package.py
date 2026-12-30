#!/usr/bin/env python3
"""Gera o pacote autocontido geomarket-deploy (teste / Pix simulado).

Uso:
  PYTHONPATH=. python3 scripts/build_deploy_package.py
  PYTHONPATH=. python3 scripts/build_deploy_package.py --out /tmp/geomarket-deploy

Saída: <out>/ + /opt/cursor/artifacts/geomarket-deploy.tar.gz
Templates em scripts/deploy-package/ (deploy.sh, worker-entry, README, bundle).
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import tarfile
import time
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "scripts" / "deploy-package"
ARTIFACT_TAR = Path("/opt/cursor/artifacts/geomarket-deploy.tar.gz")
PREFIX = "geomarket-"
ADMIN_EMAIL = "infotech.business.ia@gmail.com"
WRANGLER_VERSION = "3.114.15"
COMPAT_DATE = "2025-07-18"


def run(cmd: list[str], cwd: Path | None = None) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.check_call(cmd, cwd=str(cwd or ROOT))


def copy_tree(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for path in src.rglob("*"):
        rel = path.relative_to(src)
        target = dst / rel
        if path.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)


def load_vitrine(version: str) -> Any:
    parts = sorted((ROOT / "data/public/v" / version / "vitrine").rglob("*.parquet"))
    if not parts:
        raise SystemExit(f"Sem vitrine em data/public/v/{version}/vitrine")
    return pa.concat_tables([pq.read_table(p) for p in parts]).to_pandas()


def sql_escape(v: Any) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if v != v:
            return "NULL"
        return str(int(v)) if float(v).is_integer() else str(v)
    s = str(v).replace("'", "''")
    return f"'{s}'"


SCHEMA_SQL = (TEMPLATES / "0001_schema.sql").read_text(encoding="utf-8") if (TEMPLATES / "0001_schema.sql").exists() else ""


def write_seed_sql(df, metrics: dict, out: Path) -> dict:
    assert "telefone" not in df.columns
    assert "email" not in df.columns
    assert "nome_socio" not in df.columns
    n_ei = int(df["pessoa_natural"].sum()) if "pessoa_natural" in df.columns else 0
    n = len(df)
    lines: list[str] = [
        "-- Carga amostra SP filtrada (sem MEI vendável; EI sem contato; sem sócio PF)",
        "DELETE FROM lead_vitrine;",
        "DELETE FROM metrica_carga;",
        "DELETE FROM fonte_saude;",
        "DELETE FROM cota_uso_dia;",
    ]
    cols = [
        "lead_id",
        "cnpj_mascara",
        "nome_mascara",
        "uf",
        "municipio_ibge",
        "bairro",
        "setor",
        "lat3",
        "lon3",
        "cnae",
        "porte",
        "natureza",
        "pessoa_natural",
        "simples",
        "abertura",
        "matriz",
        "filiais",
        "score",
        "niveis",
    ]
    for _, row in df.iterrows():
        vals = ", ".join(sql_escape(row.get(c)) for c in cols)
        lines.append(f"INSERT INTO lead_vitrine ({', '.join(cols)}) VALUES ({vals});")

    payload = json.dumps(metrics, ensure_ascii=False).replace("'", "''")
    versao = metrics.get("carga", {}).get("versao", "2026-11-real")
    comp = metrics.get("carga", {}).get("receita_competencia", "2026-11")
    gerado = metrics.get("gerado_em", "")
    lines.append(
        "INSERT INTO metrica_carga (versao, competencia, gerado_em, payload_json) "
        f"VALUES ('{versao}', '{comp}', '{gerado}', '{payload}');"
    )
    fontes = (metrics.get("saude") or {}).get("fontes") or {}
    now = int(time.time())
    for nome, f in fontes.items():
        lines.append(
            "INSERT INTO fonte_saude (fonte, ligado, ultimo_sucesso, bloqueios_429, limite_diario, usado_hoje, motivo_off, atualizado_em) VALUES ("
            f"{sql_escape(nome)}, {1 if f.get('ligado') else 0}, {sql_escape(f.get('ultimo_sucesso'))}, "
            f"{int(f.get('bloqueios_429') or 0)}, {sql_escape(f.get('limite_diario'))}, "
            f"{int(f.get('usado_hoje') or 0)}, {sql_escape(f.get('motivo_off'))}, {now});"
        )
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    size = out.stat().st_size
    return {"leads": n, "ei_sanitizados": n_ei, "seed_bytes": size, "seed_mb": round(size / 1e6, 3)}


def ensure_schema_template() -> str:
    path = TEMPLATES / "0001_schema.sql"
    if path.exists():
        return path.read_text(encoding="utf-8")
    # fallback mínimo se template ausente
    raise SystemExit("Falta scripts/deploy-package/0001_schema.sql")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="/tmp/geomarket-deploy")
    ap.add_argument("--version", default="2026-11-real")
    ap.add_argument("--skip-npm", action="store_true")
    ap.add_argument("--artifact-tar", default=str(ARTIFACT_TAR))
    args = ap.parse_args()
    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    run(["pnpm", "--filter", "@infotech/web", "build"])
    run(["python3", "scripts/gerar_metricas_admin.py", "--version", args.version], cwd=ROOT)
    metrics_path = ROOT / "data/public/v" / args.version / "metrics.json"
    metrics = json.loads(metrics_path.read_text(encoding="utf-8"))

    sql_dir = out / "sql"
    sql_dir.mkdir()
    (sql_dir / "0001_schema.sql").write_text(ensure_schema_template(), encoding="utf-8")
    df = load_vitrine(args.version)
    seed_stats = write_seed_sql(df, metrics, sql_dir / "0003_seed_sp.sql")

    assets = out / "assets"
    assets.mkdir()
    dist = ROOT / "apps/web/dist"
    for name in ["index.html", "leads.json", "mercado.json"]:
        shutil.copyfile(dist / name, assets / name)
    copy_tree(dist / "assets", assets / "assets")
    data_dst = assets / "data"
    data_dst.mkdir()
    shutil.copyfile(metrics_path, data_dst / "metrics-current.json")
    ver_dst = data_dst / "v" / args.version
    ver_dst.mkdir(parents=True)
    shutil.copyfile(metrics_path, ver_dst / "metrics.json")
    pub = ROOT / "data/public/v" / args.version
    for sub in ["manifest.json", "publish_summary.json"]:
        p = pub / sub
        if p.exists():
            shutil.copyfile(p, ver_dst / sub)
    seo_src = ROOT / "data/public/seo"
    if seo_src.exists():
        copy_tree(seo_src, assets / "seo")

    (out / "src").mkdir()
    (out / "scripts").mkdir()
    shutil.copyfile(TEMPLATES / "worker-entry.js", out / "src" / "index.js")
    shutil.copyfile(TEMPLATES / "bundle.mjs", out / "scripts" / "bundle.mjs")
    shutil.copyfile(TEMPLATES / "deploy.sh", out / "deploy.sh")
    shutil.copyfile(TEMPLATES / "README.md", out / "README.md")

    run(
        [
            "pnpm",
            "dlx",
            "esbuild@0.25.0",
            "apps/api/src/index.ts",
            "--bundle",
            "--format=esm",
            "--platform=neutral",
            "--target=es2022",
            f"--outfile={out / 'src' / 'app.mjs'}",
            "--conditions=worker",
            "--external:node:*",
            "--external:cloudflare:workers",
        ],
        cwd=ROOT,
    )

    pkg = {
        "name": "geomarket-deploy",
        "private": True,
        "type": "module",
        "engines": {"node": ">=20"},
        "scripts": {"build": "node scripts/bundle.mjs"},
        "dependencies": {"hono": "4.7.2"},
        "devDependencies": {"esbuild": "0.25.0", "wrangler": WRANGLER_VERSION},
    }
    (out / "package.json").write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
    (out / "wrangler.toml").write_text(
        f'''# Template — apply gera wrangler.runtime.toml com IDs reais
name = "geomarket-api"
main = "dist/worker.mjs"
compatibility_date = "{COMPAT_DATE}"
compatibility_flags = ["nodejs_compat"]
workers_dev = true

[assets]
directory = "./assets"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "geomarket-db"
database_id = "00000000-0000-0000-0000-000000000000"

[[kv_namespaces]]
binding = "KV"
id = "00000000000000000000000000000000"

[ai]
binding = "AI"

[vars]
ENVIRONMENT = "production"
PAYMENT_PROVIDER = "mock"
FEATURE_IA_PRO = "false"
DATA_VERSION = "{args.version}"
PUBLIC_DATA_BASE_URL = "/data"
ADMIN_EMAILS = "{ADMIN_EMAIL}"
GEOMARKET_AI_FRAC = "0.15"
PUBLIC_RATE_LIMIT_PER_MIN = "60"
''',
        encoding="utf-8",
    )

    meta = {
        "prefix": PREFIX,
        "admin_email": ADMIN_EMAIL,
        "wrangler": WRANGLER_VERSION,
        "seed": seed_stats,
        "version": args.version,
        "resources": {
            "worker": "geomarket-api",
            "d1": "geomarket-db",
            "kv": "geomarket-kv",
            "r2": "geomarket-public",
        },
        "limits": {
            "ai_geomarket_pct": 15,
            "ai_account_soft_pct": 70,
            "services_pct": 20,
            "public_rate_limit_per_min": 60,
            "ai_neurons_cap": 1500,
            "cron_min_minutes": 15,
        },
    }
    (out / "deploy-meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")

    if not args.skip_npm:
        run(["npm", "install"], cwd=out)
        run(["npm", "run", "build"], cwd=out)
        # Garante +x nos bins antes do tar (alguns FS ignoram; o tar filter reforça)
        for bin_dir in out.glob("**/node_modules/.bin"):
            for f in bin_dir.iterdir():
                try:
                    f.chmod(0o755)
                except OSError:
                    pass
        try:
            (out / "deploy.sh").chmod(0o755)
        except OSError:
            pass

    tar_path = Path(args.artifact_tar)
    tar_path.parent.mkdir(parents=True, exist_ok=True)
    # também espelha ao lado do out
    side = out.with_name("geomarket-deploy.tar.gz")

    def _filt(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
        if "/.wrangler/" in info.name or info.name.endswith("wrangler.runtime.toml"):
            return None
        name = info.name.replace("\\", "/")
        if name.endswith("deploy.sh") or "/node_modules/.bin/" in name:
            info.mode = 0o755
        elif info.isfile():
            info.mode = 0o644
        return info

    for dest in {tar_path, side}:
        if dest.exists():
            dest.unlink()
        with tarfile.open(dest, "w:gz") as tar:
            tar.add(out, arcname="geomarket-deploy", filter=_filt)

    print(json.dumps({"out": str(out), "tar": str(tar_path), "meta": meta}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
