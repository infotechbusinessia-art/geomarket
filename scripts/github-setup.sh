#!/usr/bin/env bash
# Cria/espelha os repositórios do Geo Market na conta GitHub (infotechbusinessia-art).
# Você roda com a credencial; este script NÃO grava token em arquivo.
#
#   export GH_TOKEN='…'   # ou gh auth login
#   ./scripts/github-setup.sh criar
#   ./scripts/github-setup.sh publicar-dados 2026-11
#   ./scripts/github-setup.sh espelhar
set -euo pipefail
ORG="${GEOMARKET_GH_ORG:-infotechbusinessia-art}"
CODIGO="${GEOMARKET_REPO_CODIGO:-geomarket}"
DADOS="${GEOMARKET_REPO_DADOS_NOME:-geomarket-dados}"
IBGE="${GEOMARKET_REPO_IBGE:-geomarket-ibge}"
CMD="${1:-}"
MES="${2:-${GEOMARKET_MES:-2026-11}}"
DADOS_DIR="${GEOMARKET_DADOS:-$HOME/geomarket-dados}"

precisa_gh() {
  command -v gh >/dev/null || { echo "Instale o GitHub CLI (gh)."; exit 1; }
  gh auth status -h github.com >/dev/null 2>&1 || { echo "Faça: gh auth login (ou exporte GH_TOKEN)."; exit 1; }
}

criar() {
  precisa_gh
  echo "Conta/org: $ORG"
  # Código + robôs: público
  gh repo view "$ORG/$CODIGO" >/dev/null 2>&1 || \
    gh repo create "$ORG/$CODIGO" --public --description "Geo Market — código e robôs" --clone=false
  # Dados vendáveis: PRIVADO
  gh repo view "$ORG/$DADOS" >/dev/null 2>&1 || \
    gh repo create "$ORG/$DADOS" --private --description "Geo Market — pacotes cifrados e enriquecimento" --clone=false
  # IBGE espelho público (opcional)
  gh repo view "$ORG/$IBGE" >/dev/null 2>&1 || \
    gh repo create "$ORG/$IBGE" --public --description "Geo Market — espelho IBGE (sem dados vendáveis)" --clone=false
  echo "Repos: $ORG/$CODIGO (público), $ORG/$DADOS (privado), $ORG/$IBGE (público)"
  echo "Configure no Actions do código:"
  echo "  vars.GEOMARKET_REPO_DADOS=$ORG/$DADOS"
  echo "  secrets.DADOS_TOKEN=… (repo privado, contents:read/write)"
  echo "  secrets.GEOMARKET_DATA_KEY=… (64 hex)"
  echo "  secrets.ROBO_TOKEN=… (≥24 chars)"
}

publicar_dados() {
  precisa_gh
  export GEOMARKET_REPO_DADOS="${GEOMARKET_REPO_DADOS:-$ORG/$DADOS}"
  export GITHUB_DATA_TOKEN="${GITHUB_DATA_TOKEN:-${GH_TOKEN:?}}"
  PYTHONPATH=src python3 -m geomarket publicar --mes "$MES"
}

espelhar() {
  precisa_gh
  # Empurra o remoto origin atual para o repo público de código (sem forçar histórico alheio).
  local url
  url="$(gh repo view "$ORG/$CODIGO" --json url -q .url)"
  echo "Adicione o remoto e empurre a main quando quiser:"
  echo "  git remote add github $url || git remote set-url github $url"
  echo "  git push -u github main"
}

case "$CMD" in
  criar) criar ;;
  publicar-dados) publicar_dados ;;
  espelhar) espelhar ;;
  *)
    echo "Uso: $0 criar | publicar-dados [AAAA-MM] | espelhar"
    exit 1
    ;;
esac
