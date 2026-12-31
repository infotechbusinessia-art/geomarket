# Relatório — Área admin + travas de cota (amostra real SP)

> **Registro da versão de 30/12, substituída em 31/12.** O painel e as travas foram refeitos: rotas, login e
> comandos citados abaixo não valem mais, e a "coordenada 100%" era sintética (duas posições fixas). O que está
> em uso hoje é descrito em `DEPLOY.md`.

Gerado a partir de `data/public/v/2026-11-real/metrics.json` e do painel `/admin` em runtime local. **Nenhum número inventado.**

## Como foi medido

1. Pipeline já publicado da amostra `data/raw/2026-11-real` (ZIPs Receita).
2. `PYTHONPATH=. python3 scripts/gerar_metricas_admin.py --version 2026-11-real`
3. `pnpm test` (core quotas, API admin/auth/IA, predeploy dry-run, web).
4. Preview `PORT=4317 pnpm --filter @infotech/web start` → login admin → `GET /api/admin/dashboard`.

## Números reais exibidos no painel

### 1. Base (carga Receita `2026-11`, UF SP)

| Métrica | Valor |
| --- | ---: |
| Ativos processados | **2765** |
| Vendáveis (PJ+EI) | **2661** |
| PJ | **2088** |
| Empresário individual | **573** |
| MEI excluídos (só contagem) | **104** |
| Food service CNAE56 vendáveis | **411** |
| Food service CNAE56 MEI | **39** |
| Food service CNAE56 ativos | **450** |
| Versão / competência | `2026-11-real` / `2026-11` |
| SEO páginas HTML | **353** |
| Porta MEI zero | verde |
| Porta Pessoa natural | verde |

UF 100% SP (2765). Top município na amostra: código IBGE `7107` com 948 ativos.

### 2. Cobertura (vitrine)

| Nível | N | % |
| --- | ---: | ---: |
| Essencial | 2661 | 100% |
| Completo | 0 | 0% |
| Vertical | 0 | 0% |

| Campo | N | % | Status |
| --- | ---: | ---: | --- |
| coordenada | 2661 | 100% | parcial_sintetica (lat3/lon3) |
| bairro | (da vitrine) | — | ok |
| score | 2661 | 100% | ok_basico |
| telefone_valido / MX / site / PGFN / CEIS / reputação / vertical… | **0** | **0%** | `nao_implementado` |

Pessoa natural na vitrine (agregado, sem PII): **573**.

### 3. Evolução

Série inicia nesta carga (um ponto diário/mensal):

- Cobertura coordenada: 100% no dia da geração.
- Fila enriquecimento: pendentes 0, processados 0, erro 0 (sem jobs persistidos ainda).
- Carga: ~4,3 s (publish_summary), 2661 linhas vendáveis, 104 MEI agregados, portas verdes.

### 4. Saúde e travas (conta compartilhada InvestX)

| Trava | Valor no painel |
| --- | --- |
| Prefixo recursos | `geomarket-` |
| AI Geo Market | **15%** da cota diária de neurons (cap 1500 / 10000) |
| Soft limit conta | **70%** → desliga IA até o dia seguinte |
| Fail-closed | **sim** (sem analytics → IA off) |
| Serviços Free | **20%** cada (Workers req, KV, D1, R2) |
| Workflow mensal | `local_ok` nesta rodada |
| Scrapers Maps/RA/IG | desligados por padrão |

Contadores próprios começam em 0 até haver tráfego; o painel mostra usado/cap/%.

### 5. Negócio (runtime D1/memória)

Na sessão de smoke: usuários demo, Pix/leads/IA conforme uso do preview (não inventados na carga). Buscas vazias até haver eventos.

### 6. Acesso

- `/admin` fora do layout público; login por código; allowlist `ADMIN_EMAILS`.
- Todas as rotas `/api/admin/*` exigem sessão no servidor.
- CSV: `/api/admin/export.csv?table=cobertura|cotas|base_uf|base_cnae`.
- LGPD: sem listas de MEI/PN; MEI só em contagens.

## Testes

- `packages/core/tests/quotas.test.ts` — 15%, 70%, fail-closed, 20%, prefixo.
- `apps/api/tests/admin_quotas.test.ts` — auth, dashboard 2765/2661/104/411, CSV, IA 429.
- `scripts/test_predeploy.mjs` — dry-run lista só `geomarket-*`.

## Deploy (ainda sem deploy)

Ver `docs/DEPLOY.md`: pré-deploy obrigatório, token só em env, permissões mínimas (Workers Scripts, D1, R2, KV, Workers AI + Analytics read), sem DNS/Zone/Pages/Access/Billing.

## Capturas

- ![Base](/opt/cursor/artifacts/admin-base.png) — Base: 2765 / 2661 / 104 / CNAE56 411
- ![Cotas](/opt/cursor/artifacts/admin-cotas.png) — Saúde: teto 15%, soft 70%, serviços 20%, prefixo `geomarket-`
- Full page: `/opt/cursor/artifacts/admin-full.png`
