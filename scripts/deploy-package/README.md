# Geo Market — pacote de deploy TESTE (Pix simulado)

Conta alvo: **Infotech.business.ia@gmail.com's Account** (o script resolve o account id via `GET /accounts`).

## Pré-requisitos (máquina Linux)

O `deploy.sh` restaura `chmod +x` em `node_modules/.bin` se o tar perder o bit de execução.

- Node.js 20+
- `curl`
- Token com: Workers Scripts, D1, R2 Storage, KV Storage, Workers AI = **Edit**; Account Settings = **Read**
- Token **somente** inline — nunca em `.env`, `wrangler.toml`, arquivo ou log

## Comandos

```bash
# 1) Dry-run (lista nomes; falha se for tocar fora de geomarket- / investx|einstein)
CLOUDFLARE_API_TOKEN=… ./deploy.sh plan

# 2) Criar/reutilizar recursos + schema + carga SP + deploy workers.dev
CLOUDFLARE_API_TOKEN=… ./deploy.sh apply

# 3) Smoke HTTP
./deploy.sh smoke https://geomarket-api.<seu-subdomain>.workers.dev
```

## Recursos (`geomarket-*` apenas)

| Tipo | Nome |
| --- | --- |
| Worker | `geomarket-api` |
| D1 | `geomarket-db` |
| KV | `geomarket-kv` |
| R2 | `geomarket-public` (só se já habilitado sem cartão; senão pulado) |

**Nunca toca:** Pages `investx-app`, `investx-app-staging`, `einstein-core`, nem qualquer recurso com `investx`/`einstein`.

## Limites configurados

| Trava | Valor |
| --- | --- |
| Workers AI Geo Market | **15%** via `cota_uso_dia` (cap 1500/10000) — sem precisar de CF_API_TOKEN |
| Soft limit conta AI | **70%** só com Account Analytics Read; **sem token fica inativo** |
| Workers / KV / D1 / R2 | **20%** da cota Free diária → 429 / somente leitura |
| Rate limit público | **60 req/min/IP** (KV) |
| Cron | nenhum &lt; 15 min (nenhum cron neste pacote de teste) |
| Pagamento | Pix **simulado** (`PAYMENT_PROVIDER=mock`) |
| Admin | `ADMIN_EMAILS=infotech.business.ia@gmail.com` |

## Login admin sem e-mail (modo teste)

Não há provedor de e-mail Free configurado. No `apply`, um código de **6 dígitos** é gerado, gravado no secret `ADMIN_BOOTSTRAP_CODE` e **impresso uma vez** no terminal. Em `/admin`, informe o e-mail `infotech.business.ia@gmail.com` e esse código (também aceito via `request-code` em ambiente de teste).

## Conteúdo D1

Schema + carga da amostra real SP **filtrada**:

- sem MEI vendável
- EI (`pessoa_natural`) sem telefone/e-mail/sócio PF
- dentro do Free D1 (milhares de linhas, &lt; poucos MB)

## Local

```bash
./deploy.sh local
npx wrangler dev --config wrangler.runtime.toml --port 8788 --local
./deploy.sh smoke http://127.0.0.1:8788
```

## Secrets

`apply` grava `VERSION_SECRET`, `MOCK_WEBHOOK_SECRET`, `ADMIN_BOOTSTRAP_CODE`.
**Não** grava `CF_API_TOKEN` no Worker (token de deploy ≠ analytics). Soft 70% da conta
fica inativo até existir token com Account Analytics Read; o cap 15% Geo Market usa só D1.
