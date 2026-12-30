#!/usr/bin/env python3
"""Publica artefatos em Cloudflare R2 via API S3-compatível.

Segredos esperados (env):
  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


REQUIRED = ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET")


def missing_secrets() -> list[str]:
    return [name for name in REQUIRED if not os.environ.get(name)]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True, help="Diretório com current.json e v/")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    missing = missing_secrets()
    if missing:
        print(
            "ERRO: segredos R2 ausentes: "
            + ", ".join(missing)
            + ". Configure os secrets do GitHub (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, "
            "R2_SECRET_ACCESS_KEY, R2_BUCKET) e rode de novo. Nada foi publicado.",
            file=sys.stderr,
        )
        return 2

    root = Path(args.dir)
    if not (root / "current.json").exists():
        print(f"ERRO: current.json não encontrado em {root}", file=sys.stderr)
        return 2

    files = [p for p in root.rglob("*") if p.is_file() and p.name != ".version_secret"]
    print(f"Arquivos a enviar: {len(files)}")

    if args.dry_run:
        for p in files[:20]:
            print(f"  DRY {p.relative_to(root)}")
        if len(files) > 20:
            print(f"  ... +{len(files) - 20} arquivos")
        return 0

    try:
        import boto3
        from botocore.config import Config
    except ImportError:
        print("ERRO: boto3 não instalado", file=sys.stderr)
        return 2

    account = os.environ["R2_ACCOUNT_ID"]
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        config=Config(signature_version="s3v4"),
        region_name="auto",
    )
    bucket = os.environ["R2_BUCKET"]

    for path in files:
        key = str(path.relative_to(root)).replace("\\", "/")
        extra = {}
        if path.name == "current.json":
            extra["CacheControl"] = "public, max-age=60"
        elif path.suffix in {".parquet", ".bin", ".gz", ".html", ".json"}:
            extra["CacheControl"] = "public, max-age=31536000, immutable"
        client.upload_file(str(path), bucket, key, ExtraArgs=extra or None)
        print(f"OK {key}")

    print(f"Publicação concluída: {len(files)} arquivos → s3://{bucket}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
