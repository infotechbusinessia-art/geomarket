#!/usr/bin/env bash
# Geo Market — pacote de deploy TESTE (Pix simulado)
# Uso (token só inline, nunca em arquivo):
#   CLOUDFLARE_API_TOKEN=… ./deploy.sh plan
#   CLOUDFLARE_API_TOKEN=… ./deploy.sh apply
#   ./deploy.sh smoke https://geomarket-api.<subdomain>.workers.dev
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

# Tar/FS pode perder +x em node_modules/.bin — restaura no início
ensure_exec_bins() {
  chmod +x "$ROOT/deploy.sh" 2>/dev/null || true
  if [[ -d node_modules/.bin ]]; then
    chmod u+x node_modules/.bin/* 2>/dev/null || true
  fi
  # bins aninhados (wrangler etc.)
  if command -v find >/dev/null 2>&1; then
    find node_modules -type d -name .bin 2>/dev/null | while read -r d; do
      chmod u+x "$d"/* 2>/dev/null || true
    done
  fi
}
ensure_exec_bins

PREFIX="geomarket-"
WORKER_NAME="geomarket-api"
D1_NAME="geomarket-db"
KV_TITLE="geomarket-kv"
R2_NAME="geomarket-public"
ADMIN_EMAIL="infotech.business.ia@gmail.com"
FORBIDDEN_RE='investx|einstein'

mask_token() {
  if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
    echo "(ausente)"
  else
    echo "(presente, ${#CLOUDFLARE_API_TOKEN} chars — valor omitido)"
  fi
}

need_token() {
  if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
    echo "ERRO: defina CLOUDFLARE_API_TOKEN inline no comando (não grave em arquivo)." >&2
    exit 2
  fi
}

cf() {
  # $1 = method, $2 = path after /client/v4, resto = curl args body
  local method="$1"; shift
  local path="$1"; shift
  curl -sS -X "$method" "https://api.cloudflare.com/client/v4${path}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    -H "Content-Type: application/json" \
    "$@"
}

resolve_account() {
  local resp
  resp="$(cf GET /accounts)"
  ACCOUNT_ID="$(node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    if(!d.success) { console.error("Falha GET /accounts"); process.exit(1); }
    const list=d.result||[];
    if(!list.length) { console.error("Nenhuma conta"); process.exit(1); }
    const want=process.env.CF_ACCOUNT_NAME||"";
    let a=list[0];
    if(want){
      const hit=list.find(x=>String(x.name||"").toLowerCase().includes(want.toLowerCase()));
      if(hit) a=hit;
    }
    // prefer account matching Infotech.business
    const pref=list.find(x=>/infotech\.business/i.test(x.name||""));
    if(pref) a=pref;
    process.stdout.write(a.id+"\t"+a.name);
  ' <<<"$resp")"
  ACCOUNT_NAME="${ACCOUNT_ID#*$'\t'}"
  ACCOUNT_ID="${ACCOUNT_ID%%$'\t'*}"
  if [[ -z "$ACCOUNT_ID" ]]; then
    echo "ERRO: não foi possível obter account id" >&2
    exit 1
  fi
}

assert_safe_name() {
  local name="$1"
  if [[ ! "$name" =~ ^geomarket- ]]; then
    echo "ERRO: nome fora do prefixo geomarket-: $name" >&2
    exit 1
  fi
  if echo "$name" | grep -Eiq "$FORBIDDEN_RE"; then
    echo "ERRO: nome proibido (investx/einstein): $name" >&2
    exit 1
  fi
}

cmd_plan() {
  need_token
  echo "=== geomarket deploy PLAN (dry-run) ==="
  echo "CLOUDFLARE_API_TOKEN: $(mask_token)"
  resolve_account
  echo "Conta: $ACCOUNT_NAME"
  echo "Account ID: $ACCOUNT_ID"
  echo
  echo "Recursos planejados (somente ${PREFIX}*):"
  echo "  - worker:  $WORKER_NAME   (put / workers.dev only)"
  echo "  - d1:      $D1_NAME"
  echo "  - kv:      $KV_TITLE"
  echo "  - r2:      $R2_NAME       (somente se já habilitado sem billing)"
  echo
  for n in "$WORKER_NAME" "$D1_NAME" "$KV_TITLE" "$R2_NAME"; do
    assert_safe_name "$n"
  done

  # Consulta API — nunca altera
  echo "— Workers existentes (filtro ${PREFIX}* / alerta investx|einstein) —"
  local w
  w="$(cf GET "/accounts/${ACCOUNT_ID}/workers/scripts")"
  node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const list=(d.result||[]).map(x=>x.id||x.name).filter(Boolean);
    const ours=list.filter(n=>n.startsWith("geomarket-"));
    const bad=list.filter(n=>/investx|einstein/i.test(n));
    console.log("geomarket-*:", ours.join(", ")||"(nenhum)");
    console.log("investx/einstein na conta (NÃO serão tocados):", bad.join(", ")||"(nenhum)");
    for (const n of ["investx-app","investx-app-staging","einstein-core"]) {
      if (bad.includes(n) || list.includes(n)) console.log("protegido:", n);
    }
  ' <<<"$w"

  echo "— D1 —"
  local d1
  d1="$(cf GET "/accounts/${ACCOUNT_ID}/d1/database")"
  node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const list=(d.result||[]);
    const ours=list.filter(x=>String(x.name||"").startsWith("geomarket-"));
    const foreign=list.filter(x=>!String(x.name||"").startsWith("geomarket-"));
    console.log("geomarket-*:", ours.map(x=>x.name+"="+x.uuid).join(", ")||"(nenhum — será criado)");
    console.log("outros D1 (intocáveis):", foreign.length);
    for (const x of foreign) {
      if (/investx|einstein/i.test(x.name||"")) console.log("protegido D1:", x.name);
    }
  ' <<<"$d1"

  echo "— KV namespaces —"
  local kv
  kv="$(cf GET "/accounts/${ACCOUNT_ID}/storage/kv/namespaces")"
  node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const list=(d.result||[]);
    const ours=list.filter(x=>String(x.title||"").startsWith("geomarket-"));
    console.log("geomarket-*:", ours.map(x=>x.title+"="+x.id).join(", ")||"(nenhum — será criado)");
    for (const x of list) {
      if (/investx|einstein/i.test(x.title||"")) console.log("protegido KV:", x.title);
    }
  ' <<<"$kv"

  echo "— R2 (pode exigir ativação) —"
  local r2code
  r2code="$(curl -sS -o /tmp/gm_r2.json -w "%{http_code}" -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets" || true)"
  node -e '
    const fs=require("fs");
    const code=process.argv[1];
    let d={};
    try { d=JSON.parse(fs.readFileSync("/tmp/gm_r2.json","utf8")); } catch {}
    if (code === "200" && d.success) {
      const list=d.result||d.result?.buckets||[];
      const arr=Array.isArray(list)?list:(list.buckets||[]);
      const ours=arr.filter(x=>String(x.name||"").startsWith("geomarket-"));
      console.log("R2 OK (habilitado). geomarket-*:", ours.map(x=>x.name).join(", ")||"(nenhum)");
      console.log("PLAN: tentará garantir bucket geomarket-public");
    } else {
      console.log("R2 indisponível/billing/ativação (HTTP "+code+"). PLAN: PULAR R2 e usar D1/KV/assets.");
    }
  ' "$r2code"
  rm -f /tmp/gm_r2.json

  echo "— Pages projects (somente leitura; NUNCA alterar) —"
  local pages
  pages="$(cf GET "/accounts/${ACCOUNT_ID}/pages/projects" || true)"
  node -e '
    let d={}; try{d=JSON.parse(require("fs").readFileSync(0,"utf8"));}catch{}
    const list=d.result||[];
    for (const p of list) {
      const n=p.name||p.id;
      if (/investx|einstein/i.test(n)) console.log("Pages protegido (não tocar):", n);
    }
  ' <<<"$pages" || true

  # Falha se o wrangler.toml do pacote citar nome sujo
  if grep -Eiq "$FORBIDDEN_RE" wrangler.toml; then
    echo "ERRO: wrangler.toml contém investx/einstein" >&2
    exit 1
  fi
  if ! grep -q "name = \"$WORKER_NAME\"" wrangler.toml; then
    echo "ERRO: wrangler.toml name != $WORKER_NAME" >&2
    exit 1
  fi

  echo
  echo "OK plan. Nada foi criado. Rode: CLOUDFLARE_API_TOKEN=… ./deploy.sh apply"
}

ensure_d1() {
  local resp id
  resp="$(cf GET "/accounts/${ACCOUNT_ID}/d1/database")"
  id="$(node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const hit=(d.result||[]).find(x=>x.name===process.argv[1]);
    process.stdout.write(hit?hit.uuid:"");
  ' "$D1_NAME" <<<"$resp")"
  if [[ -n "$id" ]]; then
    echo "D1 existente: $D1_NAME ($id)"
  else
    echo "Criando D1 $D1_NAME…"
    resp="$(cf POST "/accounts/${ACCOUNT_ID}/d1/database" --data "{\"name\":\"$D1_NAME\"}")"
    id="$(node -e '
      const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
      if(!d.success){console.error(JSON.stringify(d.errors||d)); process.exit(1);}
      process.stdout.write(d.result.uuid);
    ' <<<"$resp")"
    echo "D1 criado: $id"
  fi
  D1_ID="$id"
  assert_safe_name "$D1_NAME"
}

ensure_kv() {
  local resp id
  resp="$(cf GET "/accounts/${ACCOUNT_ID}/storage/kv/namespaces")"
  id="$(node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const hit=(d.result||[]).find(x=>x.title===process.argv[1]);
    process.stdout.write(hit?hit.id:"");
  ' "$KV_TITLE" <<<"$resp")"
  if [[ -n "$id" ]]; then
    echo "KV existente: $KV_TITLE ($id)"
  else
    echo "Criando KV $KV_TITLE…"
    resp="$(cf POST "/accounts/${ACCOUNT_ID}/storage/kv/namespaces" --data "{\"title\":\"$KV_TITLE\"}")"
    id="$(node -e '
      const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
      if(!d.success){console.error(JSON.stringify(d.errors||d)); process.exit(1);}
      process.stdout.write(d.result.id);
    ' <<<"$resp")"
    echo "KV criado: $id"
  fi
  KV_ID="$id"
}

maybe_r2() {
  R2_ENABLED=0
  local code
  code="$(curl -sS -o /tmp/gm_r2.json -w "%{http_code}" -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets" || true)"
  if [[ "$code" != "200" ]]; then
    echo "R2 pulado (HTTP $code — ativação/billing). Usando assets/D1/KV."
    rm -f /tmp/gm_r2.json
    return 0
  fi
  local has
  has="$(node -e '
    const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const list=d.result?.buckets||d.result||[];
    const arr=Array.isArray(list)?list:[];
    process.stdout.write(arr.some(x=>x.name===process.argv[1])?"1":"0");
  ' "$R2_NAME" </tmp/gm_r2.json)"
  if [[ "$has" != "1" ]]; then
    echo "Criando R2 $R2_NAME…"
    local resp
    resp="$(cf POST "/accounts/${ACCOUNT_ID}/r2/buckets" --data "{\"name\":\"$R2_NAME\"}")"
    if ! node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); process.exit(d.success?0:1)' <<<"$resp"; then
      echo "R2 create falhou — pulando R2."
      rm -f /tmp/gm_r2.json
      return 0
    fi
  else
    echo "R2 existente: $R2_NAME"
  fi
  R2_ENABLED=1
  rm -f /tmp/gm_r2.json
}

write_wrangler_runtime() {
  # Gera wrangler.runtime.toml com IDs reais (sem secrets)
  local metrics_b64
  metrics_b64="$(node -e 'process.stdout.write(Buffer.from(require("fs").readFileSync("assets/data/metrics-current.json")).toString("base64"))')"
  # METRICS via file binding too large for vars — load from assets at runtime instead
  cat > wrangler.runtime.toml <<EOF
name = "$WORKER_NAME"
main = "dist/worker.mjs"
compatibility_date = "2025-07-18"
compatibility_flags = ["nodejs_compat"]
workers_dev = true
account_id = "$ACCOUNT_ID"

[assets]
directory = "./assets"
binding = "ASSETS"
not_found_handling = "single-page-application"
# Evita 1042: API (/v1,/api) passa no Worker antes do Assets/SPA
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "$D1_NAME"
database_id = "$D1_ID"

[[kv_namespaces]]
binding = "KV"
id = "$KV_ID"

EOF
  if [[ "${R2_ENABLED:-0}" == "1" ]]; then
    cat >> wrangler.runtime.toml <<EOF
[[r2_buckets]]
binding = "PUBLIC_BUCKET"
bucket_name = "$R2_NAME"

EOF
  fi
  cat >> wrangler.runtime.toml <<EOF
[ai]
binding = "AI"

[vars]
ENVIRONMENT = "production"
PAYMENT_PROVIDER = "mock"
FEATURE_IA_PRO = "false"
DATA_VERSION = "2026-11-real"
PUBLIC_DATA_BASE_URL = "/data"
ADMIN_EMAILS = "$ADMIN_EMAIL"
GEOMARKET_AI_FRAC = "0.15"
PUBLIC_RATE_LIMIT_PER_MIN = "60"
CF_ACCOUNT_ID = "$ACCOUNT_ID"
EOF
}

cmd_apply() {
  need_token
  echo "=== geomarket deploy APPLY ==="
  echo "CLOUDFLARE_API_TOKEN: $(mask_token)"
  resolve_account
  echo "Conta: $ACCOUNT_NAME ($ACCOUNT_ID)"

  # Revalida plan safety
  for n in "$WORKER_NAME" "$D1_NAME" "$KV_TITLE" "$R2_NAME"; do assert_safe_name "$n"; done
  if echo "$WORKER_NAME$D1_NAME$KV_TITLE" | grep -Eiq "$FORBIDDEN_RE"; then
    echo "ERRO: recurso proibido" >&2; exit 1
  fi

  ensure_exec_bins
  if [[ ! -f dist/worker.mjs ]]; then
    echo "Build worker…"
    npm ci --omit=dev=false
    npm run build
  fi
  if [[ ! -d node_modules/wrangler ]]; then
    npm ci
  fi
  ensure_exec_bins

  ensure_d1
  ensure_kv
  maybe_r2
  write_wrangler_runtime

  echo "Aplicando schema D1 (idempotente)…"
  npx wrangler d1 execute "$D1_NAME" --remote --yes --file=sql/0001_schema.sql --config wrangler.runtime.toml
  echo "Verificando carga SP…"
  SEED_N="$(npx wrangler d1 execute "$D1_NAME" --remote --yes --config wrangler.runtime.toml \
    --command "SELECT COUNT(*) AS n FROM lead_vitrine;" --json 2>/dev/null | node -e '
      let d=[]; try{d=JSON.parse(require("fs").readFileSync(0,"utf8"));}catch{}
      const rows=Array.isArray(d)?d:[];
      let n=0;
      for (const block of rows) {
        const r=(block.results&&block.results[0])||{};
        if (r.n!=null) n=Number(r.n);
      }
      process.stdout.write(String(n||0));
    ' || echo 0)"
  if [[ "${SEED_N:-0}" -ge 2000 ]]; then
    echo "Seed já presente ($SEED_N leads) — pulando 0003_seed_sp.sql"
  else
    echo "Aplicando carga SP filtrada (atual=$SEED_N)…"
    npx wrangler d1 execute "$D1_NAME" --remote --yes --file=sql/0003_seed_sp.sql --config wrangler.runtime.toml
  fi

  # Bootstrap admin: código de teste de uso único (sem e-mail)
  BOOT_CODE="$(node -e 'const n=crypto.getRandomValues(new Uint32Array(1))[0]%1e6; process.stdout.write(String(n).padStart(6,"0"))')"
  echo "Gravando secrets (valores não impressos, exceto código admin UMA vez)…"
  # stdin → secret put (não passa o valor em argv)
  node -e 'crypto.getRandomValues(Buffer.alloc(32)).toString("hex")' | \
    npx wrangler secret put VERSION_SECRET --config wrangler.runtime.toml
  node -e 'process.stdout.write("dev-mock-webhook-"+crypto.randomUUID())' | \
    npx wrangler secret put MOCK_WEBHOOK_SECRET --config wrangler.runtime.toml
  printf '%s' "$BOOT_CODE" | npx wrangler secret put ADMIN_BOOTSTRAP_CODE --config wrangler.runtime.toml
  # NÃO grava CF_API_TOKEN no Worker (token de deploy ≠ analytics; soft 70% fica inativo sem Account Analytics Read)
  echo "Nota: soft limit 70% da conta AI inativo sem token de analytics; cap Geo Market 15% via cota_uso_dia."

  echo "Deploy Worker (somente workers.dev)…"
  npx wrangler deploy --config wrangler.runtime.toml

  # Descobre URL
  SUB="$(cf GET "/accounts/${ACCOUNT_ID}/workers/subdomain" | node -e 'let d={};try{d=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{}; process.stdout.write((d.result&&d.result.subdomain)||"")')"
  URL="https://${WORKER_NAME}.${SUB}.workers.dev"
  echo
  echo "=== DEPLOY OK ==="
  echo "URL: $URL"
  echo "Recursos:"
  echo "  worker=$WORKER_NAME"
  echo "  d1=$D1_NAME id=$D1_ID"
  echo "  kv=$KV_TITLE id=$KV_ID"
  echo "  r2=$R2_NAME enabled=$R2_ENABLED"
  echo
  echo "ADMIN_EMAILS=$ADMIN_EMAIL"
  echo "Modo teste admin (sem e-mail): use o código abaixo UMA vez em /admin (também está no secret ADMIN_BOOTSTRAP_CODE)."
  echo "ADMIN_BOOTSTRAP_CODE=$BOOT_CODE"
  echo
  echo "Smoke: ./deploy.sh smoke $URL"
}

cmd_smoke() {
  local base="${1:-}"
  if [[ -z "$base" ]]; then
    echo "Uso: ./deploy.sh smoke https://geomarket-api.<sub>.workers.dev" >&2
    exit 2
  fi
  base="${base%/}"
  echo "=== smoke $base ==="
  fail=0
  check() {
    local name="$1" url="$2" expect="$3"
    local code body
    code="$(curl -sS -o /tmp/gm_smoke_body -w "%{http_code}" "$url" || echo 000)"
    body="$(head -c 400 /tmp/gm_smoke_body || true)"
    if [[ "$code" == "$expect" ]]; then
      echo "OK $name ($code)"
    else
      echo "FAIL $name — HTTP $code (esperado $expect) body=${body:0:120}" >&2
      fail=1
    fi
  }
  check landing "$base/" 200
  check health "$base/health" 200
  check seo "$base/seo/sp/sao-paulo/food-service" 200
  check busca "$base/api/busca?uf=SP&cnae=56&q=centro" 200
  check admin_page "$base/admin" 200
  # Pix simulado
  local pix
  pix="$(curl -sS -X POST "$base/v1/pagamentos/pix" \
    -H 'content-type: application/json' -H 'sec-fetch-site: same-origin' \
    -H "origin: $base" \
    -d "{\"pacoteId\":\"inicial\",\"idem\":\"smoke-$(date +%s)\"}" || true)"
  if echo "$pix" | grep -q 'pagamentoId'; then
    echo "OK pix mock create"
    local pid
    pid="$(node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); process.stdout.write(d.pagamentoId||d.id||"")' <<<"$pix")"
    local sim
    sim="$(curl -sS -X POST "$base/v1/pagamentos/${pid}/simular-aprovacao" \
      -H 'sec-fetch-site: same-origin' -H "origin: $base" || true)"
    if echo "$sim" | grep -q '"ok":true\|"credited":true'; then
      echo "OK pix simular-aprovacao"
    else
      echo "FAIL pix simular-aprovacao: $sim" >&2
      fail=1
    fi
  else
    echo "FAIL pix mock: $pix" >&2
    fail=1
  fi
  # compra + csv path (carrinho)
  local compra
  compra="$(curl -sS -X POST "$base/v1/compras" \
    -H 'content-type: application/json' -H 'sec-fetch-site: same-origin' \
    -d '{"idem":"smoke-compra-1","itens":[{"lead_id":1,"nivel":"essencial"}]}' || true)"
  if echo "$compra" | grep -Eq 'compraId|chaves|Saldo|402'; then
    echo "OK compras endpoint respondeu"
  else
    echo "FAIL compras: $compra" >&2
    fail=1
  fi
  # admin login endpoint
  local ac
  ac="$(curl -sS -X POST "$base/api/admin/auth/request-code" \
    -H 'content-type: application/json' -H 'sec-fetch-site: same-origin' \
    -d "{\"email\":\"$ADMIN_EMAIL\"}" || true)"
  if echo "$ac" | grep -Eq 'ok|codigoDev|autorizado|Bootstrap|bootstrap'; then
    echo "OK admin auth request-code"
  else
    echo "FAIL admin auth: $ac" >&2
    fail=1
  fi
  # leads.csv estático se existir
  check leads_json "$base/leads.json" 200
  if [[ "$fail" -ne 0 ]]; then
    echo "SMOKE FALHOU" >&2
    exit 1
  fi
  echo "SMOKE OK"
}

cmd_local() {
  echo "=== local wrangler dev (miniflare) ==="
  npm ci
  npm run build
  # IDs locais placeholder
  ACCOUNT_ID="local"
  D1_ID="local-geomarket-db"
  KV_ID="local-geomarket-kv"
  R2_ENABLED=0
  # wrangler local: sem account_id real
  cat > wrangler.runtime.toml <<EOF
name = "$WORKER_NAME"
main = "dist/worker.mjs"
compatibility_date = "2025-07-18"
compatibility_flags = ["nodejs_compat"]
workers_dev = true

[assets]
directory = "./assets"
binding = "ASSETS"
not_found_handling = "single-page-application"
# Evita 1042: API (/v1,/api) passa no Worker antes do Assets/SPA
run_worker_first = true

[[d1_databases]]
binding = "DB"
database_name = "$D1_NAME"
database_id = "local-geomarket-db"

[[kv_namespaces]]
binding = "KV"
id = "local-geomarket-kv"

[ai]
binding = "AI"

[vars]
ENVIRONMENT = "development"
PAYMENT_PROVIDER = "mock"
FEATURE_IA_PRO = "false"
DATA_VERSION = "2026-11-real"
PUBLIC_DATA_BASE_URL = "/data"
ADMIN_EMAILS = "$ADMIN_EMAIL"
ADMIN_BOOTSTRAP_CODE = "000000"
GEOMARKET_AI_FRAC = "0.15"
PUBLIC_RATE_LIMIT_PER_MIN = "60"
MOCK_ACCOUNT_AI_NEURONS = "100"
EOF
  npx wrangler d1 execute "$D1_NAME" --local --yes --file=sql/0001_schema.sql --config wrangler.runtime.toml
  npx wrangler d1 execute "$D1_NAME" --local --yes --file=sql/0003_seed_sp.sql --config wrangler.runtime.toml
  echo "Suba com: npx wrangler dev --config wrangler.runtime.toml --port 8788 --local"
  echo "Depois: ./deploy.sh smoke http://127.0.0.1:8788"
}

case "${1:-}" in
  plan) cmd_plan ;;
  apply) cmd_apply ;;
  smoke) shift; cmd_smoke "$@" ;;
  local) cmd_local ;;
  *)
    echo "Uso: CLOUDFLARE_API_TOKEN=… $0 plan|apply|local"
    echo "     $0 smoke <url>"
    exit 2
    ;;
esac
