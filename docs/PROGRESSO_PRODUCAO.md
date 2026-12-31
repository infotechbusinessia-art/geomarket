# Progresso — lista de tarefas para produção

Atualizado continuamente. Status: **feito** / **parcial** / **falta**.

## Fase 1 — Dados Brasil

| Item | Status | Nota |
|------|--------|------|
| 1.1–1.4 Receita nov/2026, pipeline, pacotes, workflow mensal | feito | Pacote `~/geomarket-dados/pacotes/2026-11` (1.4 GB). Relatório: `docs/FASE-1-DADOS.md` |
| 2.1–2.12 IBGE/POF/Censo/CEMPRE/share | feito | Mesmo relatório |
| 2.13 consumo aparente / demanda institucional | falta | Marcado “depois” na lista |
| 2.14 vigiar FTP aquisição alimentar | parcial | Fluxo mensal existe; alerta dedicado opcional |

## Fase 2 — Mapa + portal

| Item | Status | Nota |
|------|--------|------|
| Worker: prévia, compra, dedupe, listas, login, admin API | feito | |
| 3.1–3.13 Leaflet + PMTiles Brasil | feito | Pintura de áreas, bolhas, pontos; e2e 28/28 |
| 4.1–4.16 Portal mobile-first sobre dados BR | feito | SEO; `docs/FASE-2-MAPA-PORTAL.md` |
| 3.14 Valhalla | falta | Marcado “depois” |

## Fase 3 — Enriquecimento

| Item | Status | Nota |
|------|--------|------|
| A–E + workflows + passada real limitada | feito | `docs/FASE-3-ENRIQUECIMENTO.md`; C: Gemini 2.5→Groq + log HTTP; D: log/fonte + autoteste Atacadão→`quebrada`; SCRAPE_* false até validar |

## Fase 4 — Admin + produção

| Item | Status | Nota |
|------|--------|------|
| 6.x painel admin | feito | Front + API; e-mail real opcional |
| 7.x staging, GitHub dados, backup, monitor, PRODUCAO.md | feito | `docs/FASE-4-ADMIN-PRODUCAO.md` |
| Opt-out no pipeline | feito | `/api/robos/optout` + filtro no enriquecimento |

## Fase 5 — Pacote de deploy

| Item | Status | Nota |
|------|--------|------|
| plan/apply/smoke com dados BR | feito | Partes 40 MB em `artifacts/deploy-parts/`; smoke 12/12; `apply` = dono |
| Migração D1 no apply | feito | `schema.versao` + reset se colunas/versão divergirem |
| Relatório final por item | feito | `docs/RELATORIO_FINAL_PRODUCAO.md` (totais BR/UF) |

## O que você precisa fazer (credenciais)

```bash
# 1) Repos
gh auth login
./scripts/github-setup.sh criar
GITHUB_DATA_TOKEN=… GEOMARKET_REPO_DADOS=infotechbusinessia-art/geomarket-dados \
  ./scripts/github-setup.sh publicar-dados 2026-11

# 2) Deploy (na máquina com o tar do pacote)
CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY="$(cat ~/geomarket-dados/chave-dos-dados.txt)" ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY="$(cat ~/geomarket-dados/chave-dos-dados.txt)" ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev

# Opcionais
# GEMINI_API_KEY / GROQ_API_KEY / SCRAPE_* — frentes C/D
# EMAIL_PROVIDER + EMAIL_API_KEY + EMAIL_FROM — login por e-mail
# TURNSTILE_* — anti-bot
# Pix real e domínio — só o dono
```
