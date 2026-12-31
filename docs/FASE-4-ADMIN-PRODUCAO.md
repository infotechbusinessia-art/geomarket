# Fase 4 — Admin + Produção

## Entregue

| Item | Status | Onde |
|------|--------|------|
| Staging Worker/D1 | feito | `apps/api/wrangler.staging.toml`; `GEOMARKET_STAGING=1 ./deploy.sh` |
| Docs de produção | feito | `docs/PRODUCAO.md` |
| Script criar/espelhar/publicar GitHub | feito | `scripts/github-setup.sh` |
| Publicar release de dados | feito | `python -m geomarket publicar` + setup script |
| Backup D1 | feito | `.github/workflows/backup-d1.yml` |
| Monitoramento diário | feito | `.github/workflows/monitor.yml` → `/api/robos/resumo` |
| Opt-out no pipeline | feito | `GET /api/robos/optout` + filtro em `enriquecimento/orquestra.py` |
| Painel admin (front) | feito | `Admin.tsx` + API `/api/admin/*` (já na fase 2) |
| Login e-mail / código pessoal | feito | rotas conta (fase 2); e-mail real precisa `EMAIL_*` |
| Cotas fail-closed | feito | counters próprios; trava 70% conta documentada |

## Só o dono (não automatizável aqui)

- Criar os repos na conta `infotechbusinessia-art` (rodar `github-setup.sh criar` com `gh`)
- Colocar secrets no Actions e no Worker
- Pix real e domínio customizado
- Conta de e-mail (Resend/etc.) para códigos de login

## Como validar staging

```bash
GEOMARKET_STAGING=1 CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh apply
./deploy.sh smoke https://geomarket-api-staging.<sub>.workers.dev
```
