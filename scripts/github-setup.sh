#!/usr/bin/env bash
# Cria/espelha os repositórios do Geo Market na conta GitHub (infotechbusinessia-art).
# Você roda com a credencial; este script NÃO grava token em arquivo.
#
#   gh auth login   # escopos: repo, workflow
#   ./scripts/github-setup.sh criar
#   ./scripts/github-setup.sh publicar-dados 2026-11 [/caminho/assets-ja-cifrados]
#   ./scripts/github-setup.sh espelhar
#   ./scripts/github-setup.sh espelhar-bundle /caminho/repo.bundle
set -euo pipefail
ORG="${GEOMARKET_GH_ORG:-infotechbusinessia-art}"
CODIGO="${GEOMARKET_REPO_CODIGO:-geomarket}"
DADOS="${GEOMARKET_REPO_DADOS_NOME:-geomarket-dados}"
IBGE="${GEOMARKET_REPO_IBGE:-geomarket-ibge}"
CMD="${1:-}"
MES="${2:-${GEOMARKET_MES:-2026-11}}"
EXTRA="${3:-}"
DADOS_DIR="${GEOMARKET_DADOS:-$HOME/geomarket-dados}"

precisa_gh() {
  command -v gh >/dev/null || { echo "Instale o GitHub CLI (gh)."; exit 1; }
  gh auth status -h github.com >/dev/null 2>&1 || { echo "Faça: gh auth login (ou exporte GH_TOKEN)."; exit 1; }
}

token_dados() {
  # Preferência: GITHUB_DATA_TOKEN; senão o token do gh (já autenticado).
  echo "${GITHUB_DATA_TOKEN:-$(gh auth token)}"
}

criar() {
  precisa_gh
  echo "Conta/org: $ORG"
  gh repo view "$ORG/$CODIGO" >/dev/null 2>&1 || \
    gh repo create "$ORG/$CODIGO" --public --description "Geo Market — código e robôs" --clone=false
  gh repo view "$ORG/$DADOS" >/dev/null 2>&1 || \
    gh repo create "$ORG/$DADOS" --private --description "Geo Market — pacotes cifrados e enriquecimento" --clone=false
  gh repo view "$ORG/$IBGE" >/dev/null 2>&1 || \
    gh repo create "$ORG/$IBGE" --public --description "Geo Market — espelho IBGE (sem dados vendáveis)" --clone=false
  echo "Repos: $ORG/$CODIGO (público), $ORG/$DADOS (privado), $ORG/$IBGE (público)"
  echo "Actions do código ($ORG/$CODIGO):"
  echo "  vars.GEOMARKET_REPO_DADOS=$ORG/$DADOS"
  echo "  secrets.GEOMARKET_DATA_KEY=… (64 hex)"
  echo "  secrets.ROBO_TOKEN=… (≥24 chars, mesmo valor no Worker)"
  echo "  secrets.DADOS_TOKEN só se o GITHUB_TOKEN do Actions não alcançar o repo privado"
  echo "Worker: GITHUB_DATA_* opcional enquanto o site rodar com /privado embutido."
}

publicar_dados() {
  precisa_gh
  export GEOMARKET_REPO_DADOS="${GEOMARKET_REPO_DADOS:-$ORG/$DADOS}"
  export GITHUB_DATA_TOKEN
  GITHUB_DATA_TOKEN="$(token_dados)"
  local pasta="${EXTRA:-}"
  if [ -n "$pasta" ]; then
    echo "Enviando assets já cifrados de $pasta → $GEOMARKET_REPO_DADOS (dados-$MES)"
    PYTHONPATH=src python3 -m geomarket publicar --mes "$MES" --de "$pasta"
  else
    echo "Montando a partir de $DADOS_DIR/pacotes/$MES e enviando…"
    PYTHONPATH=src python3 -m geomarket publicar --mes "$MES"
  fi
}

espelhar() {
  precisa_gh
  local url
  url="$(gh repo view "$ORG/$CODIGO" --json url -q .url)"
  echo "Adicione o remoto e empurre a main:"
  echo "  git remote add github $url || git remote set-url github $url"
  echo "  git push -u github main"
}

espelhar_bundle() {
  precisa_gh
  local bundle="${2:?passe o caminho do repo.bundle}"
  local url
  url="$(gh repo view "$ORG/$CODIGO" --json url -q .url)"
  local tmp
  tmp="$(mktemp -d)"
  git clone "$bundle" "$tmp/geomarket"
  git -C "$tmp/geomarket" remote remove origin 2>/dev/null || true
  git -C "$tmp/geomarket" remote add origin "$url"
  git -C "$tmp/geomarket" push -u origin main
  rm -rf "$tmp"
  echo "main publicada em $url"
}

case "$CMD" in
  criar) criar ;;
  publicar-dados) publicar_dados ;;
  espelhar) espelhar ;;
  espelhar-bundle) espelhar_bundle "$@" ;;
  *)
    echo "Uso: $0 criar | publicar-dados [AAAA-MM] [pasta-cifrada] | espelhar | espelhar-bundle repo.bundle"
    exit 1
    ;;
esac
