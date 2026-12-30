# Relatório Sprint 6 — Recorrência, IA grátis e lançamento

**Data**: 2026-12-30

## Feito

- Assinatura Solo/Radar/Equipe + cancelamento em 1 clique (API + testes)
- IA grátis: 5 perguntas/dia; `FEATURE_IA_PRO=false`
- Página pública `/seo/sp/sao-paulo/food-service` + HTML gerado no pipeline
- Kit jurídico rascunho em `legal/`
- `docs/DEPLOY.md` com passos Cloudflare/R2/GitHub secrets
- Servidor unificado `apps/web/server.mjs` para demo local / publish-app

## Critérios (medidos)

| Critério | Resultado |
| --- | --- |
| Cancelamento assinatura | OK (teste API) |
| Cota IA | limite **5**/dia na API |
| IA Pro | flag **desligada** |
| Docs deploy | `docs/DEPLOY.md` publicado |

## Pendente

- Auditoria axe completa (0 erro crítico) — não executada neste ambiente
- Alertas de território semanais
- Conta Cloudflare + domínio + PSP (tarefas do dono)
