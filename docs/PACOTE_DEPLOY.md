# Pacote de deploy TESTE (Pix simulado)

## Artefato

`/opt/cursor/artifacts/geomarket-deploy.tar.gz` (~57 MB)

Gerador (commitado): `scripts/build_deploy_package.py` + templates em `scripts/deploy-package/`.

```bash
PYTHONPATH=. python3 scripts/build_deploy_package.py
```

## Comandos (máquina do dono, sem o repo)

```bash
tar -xzf geomarket-deploy.tar.gz
cd geomarket-deploy
# opcional se o FS não preservou +x:
chmod +x deploy.sh

CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomain>.workers.dev
```

O script resolve o account id via `GET /accounts` (preferência pelo nome contendo `Infotech.business`).

## Recursos que `apply` cria/reutiliza

| Tipo | Nome |
| --- | --- |
| Worker | `geomarket-api` (somente `*.workers.dev`) |
| D1 | `geomarket-db` |
| KV | `geomarket-kv` |
| R2 | `geomarket-public` (só se a API R2 já estiver habilitada sem billing; senão pula) |

**Nunca toca:** Pages `investx-app`, `investx-app-staging`, `einstein-core`, nem nomes com `investx`/`einstein`.

## Limites configurados

| Trava | Valor |
| --- | --- |
| AI Geo Market | **15%** da cota diária de neurons → cap **1500**/10000 |
| Soft limit conta AI | **70%** → desliga IA; analytics falha → **fail-closed** |
| Workers / KV / D1 / R2 | **20%** Free diário → 429 / somente leitura |
| Rate limit público | **60** req/min/IP (KV) |
| Cron | nenhum neste pacote (&lt;15 min proibido no projeto) |
| Pagamento | Pix **simulado** |
| Admin | `ADMIN_EMAILS=infotech.business.ia@gmail.com` |

## Admin sem e-mail

`apply` gera um código de 6 dígitos, grava no secret `ADMIN_BOOTSTRAP_CODE` e **imprime uma vez**. Em `/admin`, use o e-mail acima + esse código.

## Carga D1

2661 leads da amostra SP (vitrine): sem MEI vendável; 573 EI sanitizados (sem contato); sem sócio PF; ~1,0 MB SQL.

## Testes locais (nesta VM)

```
./deploy.sh local
npx wrangler dev --config wrangler.runtime.toml --port 8788 --local
./deploy.sh smoke http://127.0.0.1:8788
```

Resultado: **SMOKE OK** (landing, health, SEO, busca 50 CNAE56, Pix mock, compras, admin auth, leads.json). Dashboard admin: ativos **2765**, travas 15/70/20, prefixo `geomarket-`.
