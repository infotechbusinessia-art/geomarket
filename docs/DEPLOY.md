# Deploy — Info Tech BI Geo Market

Este ambiente **não faz deploy** na Cloudflare a partir daqui. O dono executa os passos abaixo na **mesma conta Cloudflare da InvestX**.

## Regras inegociáveis (conta compartilhada)

1. **Prefixo `geomarket-`** em TODOS os recursos: Workers, D1, R2, KV, Queues. Nada sem esse prefixo.
2. **Somente `*.workers.dev`** — sem DNS custom, Zone, Pages, Access ou Billing neste fluxo.
3. **Plano Free apenas** — nenhum recurso pago; cotas com corte automático (ver abaixo).
4. **Rate limit** nos endpoints públicos (`/v1/*`).
5. **Nenhum cron com intervalo &lt; 15 minutos**.
6. **Workers AI**: Geo Market ≤ **15%** da cota diária de neurons da conta; se o **uso total da conta** no dia ≥ **70%**, desliga a IA até o dia seguinte (mesmo sem gastar os 15%). Se a consulta de uso falhar → **fail-closed** (IA off).
7. **Demais Free (máx 20% cada, contadores próprios)**: requisições Workers, KV read/write, D1 read/write, R2 ops. Ao bater o limite → **429** ou **somente leitura** até o dia seguinte. Nunca gerar cobrança.
8. **Token da API** só na variável de ambiente do comando — **nunca** em arquivo, commit ou log.

## Pré-deploy (obrigatório)

```bash
# Dry-run: lista o que será criado/alterado e FALHA se faltar prefixo geomarket-
CF_API_TOKEN=… CF_ACCOUNT_ID=… node scripts/predeploy_geomarket.mjs

# Só depois do OK:
CF_API_TOKEN=… CF_ACCOUNT_ID=… node scripts/predeploy_geomarket.mjs --apply
cd apps/api && npx wrangler deploy
```

O script **não** lista/altera/apaga recursos fora de `geomarket-*` e **não** toca DNS, Zone, Pages, Access ou Billing. O valor de `CF_API_TOKEN` nunca é impresso.

Sem token (validação só do `wrangler.toml`):

```bash
node scripts/predeploy_geomarket.mjs
```

## Recursos (nomes canônicos)

| Recurso | Nome | Binding |
| --- | --- | --- |
| Worker | `geomarket-api` | — |
| D1 | `geomarket-db` | `DB` |
| R2 | `geomarket-public` | `PUBLIC_BUCKET` |
| KV | `geomarket-kv` | `KV` |
| Queue (opcional) | `geomarket-enrichment` | `ENRICH_QUEUE` |
| Workers AI | binding `AI` | `AI` |

Arquivos: `apps/api/wrangler.toml`, `infra/wrangler.toml`.

## Permissões mínimas do token API

Escopo **limitado a uma conta** (Account):

| Permissão | Nível | Motivo |
| --- | --- | --- |
| Workers Scripts | Edit | deploy do `geomarket-api` |
| D1 | Edit | `geomarket-db` + migrations |
| Workers KV Storage | Edit | `geomarket-kv` |
| Workers R2 Storage | Edit | `geomarket-public` |
| Workers AI | Run / Read usage | inferência + analytics de neurons |
| Account Analytics (read) | Read | uso diário de AI da conta (trava 70%) |

**Não** conceder: DNS, Zone, Pages, Access, Billing, Account Settings, User.

## Segredos do Worker

```bash
cd apps/api
npx wrangler d1 migrations apply geomarket-db --local
# após criar o D1 real:
npx wrangler d1 migrations apply geomarket-db

# secrets — cole o valor no prompt; não use echo em histórico compartilhado se possível
npx wrangler secret put VERSION_SECRET
npx wrangler secret put MOCK_WEBHOOK_SECRET
npx wrangler secret put CF_API_TOKEN   # analytics; mesmo token mínimo ou token read-only analytics
```

Variáveis (`[vars]` / dashboard):

- `PAYMENT_PROVIDER=mock`
- `FEATURE_IA_PRO=false`
- `DATA_VERSION=2026-11-real` (ou competência da carga)
- `PUBLIC_DATA_BASE_URL=https://…` (R2 público ou route do Worker)
- `ADMIN_EMAILS=dono@suaempresa.com`
- `GEOMARKET_AI_FRAC=0.15`
- `CF_ACCOUNT_ID=<account tag>`
- Scrapers reputação **off** por padrão: `SCRAPE_GOOGLE_MAPS`, `SCRAPE_RECLAME_AQUI`, `SCRAPE_INSTAGRAM`

## Cotas implementadas no código

| Recurso | Cap Geo Market | Comportamento |
| --- | --- | --- |
| Workers AI neurons | 15% próprios (D1); soft 70% só com analytics | 429 no cap 15%; soft 70% inativo sem token |
| Workers requests | 20% Free diário | 429 |
| KV reads / writes | 20% | 429 / somente leitura |
| D1 reads / writes | 20% | 429 / somente leitura |
| R2 ops | 20% | 429 / somente leitura |

Painel admin (`/admin`) exibe essas cotas e o status fail-closed.

## GitHub Actions (ETL mensal → R2)

Secrets do repositório:

- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET=geomarket-public`

Workflow mensal; após publicar, rode `PYTHONPATH=. python3 scripts/gerar_metricas_admin.py --version YYYY-MM` e envie `metrics.json` ao R2 (`v/YYYY-MM/metrics.json` + `metrics-current.json`).

## Front

```bash
pnpm --filter @infotech/web build
# Servir via Worker assets ou preview local:
PORT=4317 pnpm --filter @infotech/web start
```

Admin: `/admin` — allowlist `ADMIN_EMAILS`, login por código; todas as rotas `/api/admin/*` exigem sessão no servidor. MEI só em contagens; sem PII de pessoa natural.

## Checklist pré-venda

- [ ] `node scripts/predeploy_geomarket.mjs` OK
- [ ] Recursos só com prefixo `geomarket-`
- [ ] Portas MEI zero e Pessoa natural verdes
- [ ] Painel admin mostra base da carga real
- [ ] Travas AI 15%/70% e serviços 20% visíveis no admin
- [ ] Opt-out público no ar

## Pacote de deploy TESTE

Ver `docs/PACOTE_DEPLOY.md` e o artefato `/opt/cursor/artifacts/geomarket-deploy.tar.gz`.
