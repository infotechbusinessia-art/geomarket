# Geo Market: pacote de deploy (dados do Brasil, Pix simulado)

Publica o portal em `https://geomarket-api.<subdomínio>.workers.dev`, no plano gratuito.

Precisa de Linux x64, Node 20+ e um token com **Workers Scripts, D1 e Workers AI: Edit**,
**Workers KV Storage: Edit** e **Account Settings: Read**. O token vai só no comando; o pacote não o grava.

```bash
CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev
```

Staging (Worker `geomarket-api-staging`, D1 `geomarket-db-staging`):

```bash
GEOMARKET_STAGING=1 CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh apply
```

## O que o `apply` faz

1. Cria ou reaproveita o D1 (`geomarket-db` ou `-staging`) e procura o KV `geomarket-kv` (ou `-staging`) pelo nome.
   O KV precisa existir: `npx wrangler kv namespace create geomarket-kv`.
2. Leva o banco até `sql/schema.versao` **sem apagar nada**:

   | Banco | Ação |
   | --- | --- |
   | Vazio | cria com `sql/schema.sql` |
   | Versão anterior conhecida | aplica `sql/migracoes/NNNN_*.sql`, que só acrescentam |
   | Já na versão | nada |
   | Versão desconhecida ou coluna faltando | para e explica |

   `RESET_D1=1` só funciona em `./deploy.sh local`. Com o banco remoto, o deploy recusa.
3. Marca a impressão de schema Brasil (sem carga de leads no D1 — contatos ficam nos arquivos).
4. Grava `MOCK_WEBHOOK_SECRET`, `ADMIN_BOOTSTRAP_CODE` e, se informado, `GEOMARKET_DATA_KEY`.
5. Publica o Worker com o site (dados públicos; privado embutido ou via GitHub).
6. Mostra **uma vez** o código do `/admin`.

## Dados grandes

- Pacote completo (~1,4 GB com `/privado`): cabe no Free se < 20k arquivos e cada um < 25 MiB.
- Alternativa: build com `SEM_PRIVADO=1` + vars `GITHUB_DATA_REPO` / secret `GITHUB_DATA_TOKEN`.

## Entrar no `/admin`

`infotech.business.ia@gmail.com` + código mostrado. Vale um login. Novo código sem redeploy:

```bash
CLOUDFLARE_API_TOKEN='…' ./deploy.sh novo-codigo
```

## O que não é tocado

Workers, bancos e KV sem prefixo `geomarket-`, Pages, DNS, zonas, Access, cobrança e R2. O conteúdo do KV não muda.

## Limites

| Trava | Valor |
| --- | --- |
| IA do Geo Market | 15% da cota diária de neurons |
| Requisições e D1 | 20% da cota diária cada |
| IA na conta inteira | trava 70% desligada sem Account Analytics: Read |

## Testar sem conta Cloudflare

```bash
# No monorepo: pnpm preparar && pnpm --filter @infotech/api dev
# Ou neste pacote:
./deploy.sh local
./deploy.sh smoke http://127.0.0.1:8788
```
