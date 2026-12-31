#!/usr/bin/env bash
# Geo Market: pacote de deploy de teste (Pix simulado). O token vai só no comando:
#   CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan
#   CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply
#   ./deploy.sh smoke https://geomarket-api.<subdominio>.workers.dev
set -euo pipefail
cd "$(dirname "$0")"

# Alguns meios de copiar o pacote apagam a permissão de execução destes programas.
chmod u+x node_modules/@esbuild/*/bin/esbuild node_modules/@cloudflare/workerd-*/bin/workerd \
  node_modules/esbuild/bin/esbuild node_modules/workerd/bin/workerd 2>/dev/null || true

exec node deploy.mjs "$@"
