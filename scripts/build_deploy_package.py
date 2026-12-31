#!/usr/bin/env python3
"""Gera o pacote autocontido de deploy (Pix simulado, dados do Brasil).

Uso:
  GEOMARKET_DADOS=~/geomarket-dados pnpm --filter @infotech/web build
  python3 scripts/build_deploy_package.py [--out /tmp/geomarket-deploy]

SEM_PRIVADO=1 no build do site deixa o pacote leve (só público); o Worker lê
contatos da release privada no GitHub (GITHUB_DATA_REPO + GITHUB_DATA_TOKEN).

O pacote leva Worker empacotado, site (dados públicos ± privado), schema D1 e wrangler.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELOS = ROOT / "scripts" / "deploy-package"
API = ROOT / "apps/api"
SITE = ROOT / "apps/web/dist"
# 4.x aceita run_worker_first em array; 3.x quebra o deploy.
WRANGLER = "^4.34.0"


def rodar(cmd: list[str], cwd: Path = ROOT, env: dict | None = None) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=cwd, check=True, env={**os.environ, **(env or {})})


def trocar(texto: str, de: str, para: str) -> str:
    if texto.count(de) != 1:
        raise SystemExit(f"wrangler.toml mudou: esperava uma vez {de!r}")
    return texto.replace(de, para)


def conferir_publicos(site: Path) -> None:
    """Nada do que é servido como arquivo público pode ter CNPJ completo ou e-mail de empresa."""
    for arquivo in site.rglob("*"):
        if "privado" in arquivo.parts:
            continue
        if arquivo.suffix not in {".json", ".html", ".xml", ".txt"}:
            continue
        texto = arquivo.read_text(encoding="utf-8", errors="ignore")
        achado = re.search(r"\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}|[\w.+-]+@[\w-]+\.\w+|\b\d{14}\b", texto)
        if achado and achado.group() != "00.000.000/0001-00":
            raise SystemExit(f"Dado de empresa em arquivo público: {arquivo}")


def modo_no_tar(info: tarfile.TarInfo) -> tarfile.TarInfo:
    """Preserva a execução dos binários do esbuild e do workerd, sem o dono local."""
    if info.isfile():
        info.mode = 0o755 if info.mode & 0o100 else 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    return info


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=Path("/tmp/geomarket-deploy"))
    ap.add_argument("--version", default=os.environ.get("GEOMARKET_MES", "2026-11"))
    ap.add_argument("--tar", type=Path, default=Path("/tmp/geomarket-deploy.tar.gz"))
    ap.add_argument("--sem-build", action="store_true", help="Usa apps/web/dist já gerado")
    args = ap.parse_args()
    out: Path = args.out

    if not args.sem_build:
        rodar(["pnpm", "--filter", "@infotech/web", "build"])

    if not (SITE / "dados" / "atual.json").exists():
        raise SystemExit("Falta o site com dados. Rode o build com GEOMARKET_DADOS apontando para o pacote.")

    versao_site = json.loads((SITE / "dados" / "atual.json").read_text(encoding="utf-8"))["versao"]
    if versao_site != args.version:
        raise SystemExit(f"O site usa a versão {versao_site} e pediu-se {args.version}")
    conferir_publicos(SITE)

    shutil.rmtree(out, ignore_errors=True)
    (out / "sql").mkdir(parents=True)
    shutil.copytree(SITE, out / "assets")

    rodar(["npx", "wrangler", "deploy", "--dry-run", "--outdir", str(out / "worker")], cwd=API)
    for sobra in (out / "worker").iterdir():
        if sobra.name != "index.js":
            sobra.unlink()

    config = (API / "wrangler.toml").read_text(encoding="utf-8")
    config = trocar(config, 'main = "src/index.ts"', 'main = "worker/index.js"\nno_bundle = true')
    config = trocar(config, 'directory = "../web/dist"', 'directory = "assets"')
    (out / "wrangler.toml").write_text(config, encoding="utf-8")

    # Staging: mesmo pacote; o apply troca nomes se GEOMARKET_STAGING=1.
    staging = (API / "wrangler.staging.toml").read_text(encoding="utf-8")
    staging = trocar(staging, 'main = "src/index.ts"', 'main = "worker/index.js"\nno_bundle = true')
    staging = trocar(staging, 'directory = "../web/dist"', 'directory = "assets"')
    (out / "wrangler.staging.toml").write_text(staging, encoding="utf-8")

    shutil.copyfile(API / "schema.sql", out / "sql/schema.sql")
    sql_extra = API / "sql"
    for nome in ("reset.sql", "schema.versao"):
        shutil.copyfile(sql_extra / nome, out / "sql" / nome)
    shutil.copytree(sql_extra / "migracoes", out / "sql" / "migracoes")
    # Contatos ficam nos arquivos (assets/privado ou GitHub). D1 só schema operacional.
    stamp = f"brasil-{args.version}-schema"
    (out / "sql" / "carga.sql").write_text(
        f"INSERT INTO carga_aplicada (id, impressao, versao) VALUES (1, '{stamp}', '{args.version}')\n"
        "ON CONFLICT(id) DO UPDATE SET impressao = excluded.impressao, versao = excluded.versao;\n",
        encoding="utf-8",
    )
    (out / "sql" / "carga.impressao").write_text(stamp + "\n", encoding="utf-8")

    for modelo in MODELOS.iterdir():
        shutil.copyfile(modelo, out / modelo.name)
    (out / "deploy.sh").chmod(0o755)

    pacote = {
        "name": "geomarket-deploy",
        "private": True,
        "type": "module",
        "engines": {"node": ">=20"},
        "dependencies": {"wrangler": WRANGLER},
    }
    (out / "package.json").write_text(json.dumps(pacote, indent=2) + "\n", encoding="utf-8")
    rodar(["npm", "install", "--no-audit", "--no-fund"], cwd=out)

    local = out.with_name(out.name + ".tar.gz")
    with tarfile.open(local, "w:gz") as tar:
        tar.add(out, arcname="geomarket-deploy", filter=modo_no_tar)
    args.tar.parent.mkdir(parents=True, exist_ok=True)
    if args.tar != local:
        shutil.copyfile(local, args.tar)
    mb = args.tar.stat().st_size / 1e6
    print(f"{args.tar}: {mb:.1f} MB")
    if mb > 2000:
        print("Aviso: pacote grande. Prefira SEM_PRIVADO=1 + release GitHub para o apply em máquina fraca.")


if __name__ == "__main__":
    main()
