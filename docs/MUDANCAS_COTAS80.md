# Lista de mudanças — cotas 80% (revisão Cofounder)

## Comportamento

- Tetos próprios deixam de ser fixos (15% IA / 20% serviços / soft 70% conta).
- Runtime via KV `geomarket-kv` chave `config:cotas`:
  `{"workers_ai_pct":60,"servicos_pct":60,"corte_conta_pct":95}`.
- Defaults seguros **60 / 60 / 95** (temporário até InvestX publicar o próprio 20%).
- `workers_ai_pct` e `servicos_pct`: válidos 1–80; valores >80 são **clampados a 80**.
- `corte_conta_pct`: 50–99. Cache da config: **60s**.
- Corte da conta: se Analytics indicar ≥ `corte_conta_pct` da cota Free diária (neurons, requests Workers, KV, D1), o Geo Market responde **503** em IA e escritas não essenciais até o dia seguinte (UTC). Cache Analytics: **5 min**.
- Sem `CF_ANALYTICS_TOKEN` ou com falha na consulta: **fail-safe** (teto próprio efetivo ≤ 60%) + alerta no painel «corte da conta indisponível» — não ignora silenciosamente.

## Arquivos (apps/api + docs + testes)

| Área | Arquivos |
| --- | --- |
| Config KV | `src/quotas/config.ts` (novo) |
| Analytics / corte | `src/quotas/accountUsage.ts`, `src/quotas/counters.ts` |
| Middleware 503/429 | `src/index.ts` |
| IA | `src/rotas/consultor.ts` |
| Admin GET/PUT | `src/admin/rotas.ts` → `/api/admin/cotas` |
| Painel | `src/admin/painel.ts` (`cotas_config`, `corte_conta`) |
| Env / bindings | `src/ambiente.ts`, `wrangler.toml`, `wrangler.staging.toml` (KV) |
| Schema | `schema.sql` + `sql/schema.versao` → `geomarket-schema-4` (`admin_auditoria`), `sql/reset.sql` |
| Testes | `tests/apoio.ts`, `tests/cotas_admin.test.ts` |
| Docs | `docs/DEPLOY.md`, `docs/PRODUCAO.md`, este arquivo |

## Secrets / chaves novos

| Nome | Onde | Notas |
| --- | --- | --- |
| `CF_ANALYTICS_TOKEN` | Secret Worker | Só **Account Analytics: Read**. Não é token de deploy. |
| `CLOUDFLARE_ACCOUNT_ID` | Var/secret | Aceita também `CF_ACCOUNT_ID` legado. |
| KV `geomarket-kv` | Binding `KV` | Chave `config:cotas`. |
| `CF_API_TOKEN` | Legado | Ainda aceito se `CF_ANALYTICS_TOKEN` faltar. |

## Fora deste patch

- Textos hardcoded em `apps/web` (Admin.tsx ainda cita 15%/20% em copy) — atualizar numa PR de UI.
- Constantes em `packages/core` permanecem como fallback de biblioteca; o Worker passa `frac` em runtime.
