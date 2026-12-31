#!/usr/bin/env python3
"""Gera o pacote autocontido de deploy (versão de teste, Pix simulado).

Uso: python3 scripts/build_deploy_package.py [--out /tmp/geomarket-deploy]

O pacote leva o Worker já empacotado, o site, o schema e a carga do D1, e o wrangler.
Os modelos de deploy.sh, deploy.mjs e README ficam em scripts/deploy-package/.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELOS = ROOT / "scripts" / "deploy-package"
API = ROOT / "apps/api"
SITE = ROOT / "apps/web/dist"
WRANGLER = "3.114.15"


def rodar(cmd: list[str], cwd: Path = ROOT) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, cwd=cwd, check=True)


def trocar(texto: str, de: str, para: str) -> str:
    if texto.count(de) != 1:
        raise SystemExit(f"wrangler.toml mudou: esperava uma vez {de!r}")
    return texto.replace(de, para)


def conferir_publicos(site: Path) -> None:
    """Nada do que é servido como arquivo pode ter CNPJ completo ou e-mail de empresa."""
    for arquivo in site.rglob("*"):
        if arquivo.suffix not in {".json", ".html", ".xml", ".txt"}:
            continue
        texto = arquivo.read_text(encoding="utf-8")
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
    ap.add_argument("--version", default="2026-11-real")
    ap.add_argument("--tar", type=Path, default=Path("/opt/cursor/artifacts/geomarket-deploy.tar.gz"))
    args = ap.parse_args()
    out: Path = args.out

    carga = ROOT / "data/private" / args.version
    if not (carga / "carga.sql").exists():
        raise SystemExit("Falta a carga do D1. Rode antes: PYTHONPATH=. python3 scripts/gerar_dados_site.py")

    shutil.rmtree(out, ignore_errors=True)
    (out / "sql").mkdir(parents=True)

    rodar(["pnpm", "--filter", "@infotech/web", "build"])
    versao_site = json.loads((SITE / "dados/contagens.json").read_text(encoding="utf-8"))["versao"]
    if versao_site != args.version:
        raise SystemExit(f"O site usa a versão {versao_site} e a carga é {args.version}")
    conferir_publicos(SITE)
    shutil.copytree(SITE, out / "assets")

    rodar(["npx", "wrangler", "deploy", "--dry-run", "--outdir", str(out / "worker")], cwd=API)
    for sobra in (out / "worker").iterdir():
        if sobra.name != "index.js":
            sobra.unlink()

    config = (API / "wrangler.toml").read_text(encoding="utf-8")
    config = trocar(config, 'main = "src/index.ts"', 'main = "worker/index.js"\nno_bundle = true')
    config = trocar(config, 'directory = "../web/dist"', 'directory = "assets"')
    (out / "wrangler.toml").write_text(config, encoding="utf-8")

    shutil.copyfile(API / "schema.sql", out / "sql/schema.sql")
    shutil.copyfile(carga / "carga.sql", out / "sql/carga.sql")
    shutil.copyfile(carga / "carga.impressao", out / "sql/carga.impressao")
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
    print(f"{args.tar}: {args.tar.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
