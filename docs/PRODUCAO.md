# Produção — Geo Market

## Repositórios (conta `infotechbusinessia-art`)

| Repo | Visibilidade | Conteúdo |
|------|--------------|----------|
| `geomarket` | público | Código, workflows, robôs |
| `geomarket-dados` | **privado** | Releases `dados-AAAA-MM` (contatos cifrados) e `enriquecimento` |
| `geomarket-ibge` | público | Espelho IBGE (opcional) |

Criar: `./scripts/github-setup.sh criar` (com `gh auth login`).  
Publicar pacote do mês: `GITHUB_DATA_TOKEN=… GEOMARKET_REPO_DADOS=infotechbusinessia-art/geomarket-dados ./scripts/github-setup.sh publicar-dados 2026-11`.

## Workers

| Ambiente | Nome | Notas |
|----------|------|--------|
| Produção | `geomarket-api` | `*.workers.dev` |
| Staging | `geomarket-api-staging` | Mesmo código; D1 `geomarket-db-staging` |

Secrets do Worker: `GEOMARKET_DATA_KEY`, `ADMIN_BOOTSTRAP_CODE`, `MOCK_WEBHOOK_SECRET`, opcionalmente `GITHUB_DATA_TOKEN`, `EMAIL_*`, `TURNSTILE_*`, `ROBO_TOKEN`.

Vars: `ADMIN_EMAILS=infotech.business.ia@gmail.com`, `PAYMENT_PROVIDER=mock`, `GEOMARKET_AI_FRAC=0.15`, `PUBLIC_RATE_LIMIT_PER_MIN=60`.

## Dados grandes

1. Preferência: release privada no GitHub (`GITHUB_DATA_REPO` + `GITHUB_DATA_TOKEN`); o Worker tenta GitHub e cai no embutido.
2. Embutido: build com hardlinks do pacote (~1,4 GB, < 20k arquivos, cada um < 25 MiB) — cabe no Free.
3. Compras de meses antigos: só com GitHub (releases antigas). Embutido = só o mês do deploy.

## Login e e-mail

- Cliente e admin: código por e-mail se `EMAIL_PROVIDER` + `EMAIL_API_KEY` + `EMAIL_FROM`.
- Sem e-mail: modo teste (aparelho + `ADMIN_BOOTSTRAP_CODE` no terminal do `apply`).
- Turnstile opcional (`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET`).

## Opt-out

- Form público em `/privacidade` → `POST /v1/optout`.
- Admin e `GET /api/robos/optout` (Bearer `ROBO_TOKEN`) para o pipeline excluir na próxima carga.
- O pedido também apaga na hora tudo o que os robôs acharam sobre a empresa no D1.

## Enriquecimento no admin

- `/api/admin/empresas*`, `/api/admin/execucoes` e `/api/admin/auditoria`: só com sessão de admin (401 sem sessão, 403 para comprador), com limite por minuto por IP e por sessão.
- Toda consulta e mudança vai para `admin_auditoria`. Nas rotas de empresa, se o registro falhar, a resposta é 503 e o dado não sai. Exceção: `GET /api/admin/cotas`, que só lê percentuais.
- O D1 guarda até 150 mil empresas; acima disso saem as mais antigas. A fonte completa é a release cifrada.

## Backup e monitoramento

- `.github/workflows/backup-d1.yml` — export diário. **Incompleto:** não inclui `pedido` (as compras), `credito_lote` nem as tabelas do schema 5, e o arquivo vira artefato de um repositório público. Rever antes de vender de verdade.
- `.github/workflows/monitor.yml` — `POST /api/robos/resumo`.

## Cotas (fail-closed)

Contadores próprios: tetos em KV `config:cotas` (default temporário 60/60, máx. próprio 80; InvestX ≥ 20%). Corte da **conta inteira** em `corte_conta_pct` (default 95%) com `CF_ANALYTICS_TOKEN`; sem token → fail-safe 60% + alerta no admin.

## Deploy

O `apply` nunca apaga o D1 remoto: banco vazio é criado, versão 4 recebe a migração aditiva e versão desconhecida faz parar.

Ver `scripts/deploy-package/README.md` e fase 5. Token só inline: `CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan|apply`.
