# Módulo B — Reputação (nível Completo)

**Data**: 2026-12-30  
**Pacote**: `@infotech/reputacao` · fila Python `src/cnpj_etl/reputacao/`

## O que cobre

| Fonte | Tipo | Padrão | Saída |
| --- | --- | --- | --- |
| consumidor.gov.br | CSV aberto (Senacon/MJ) | **ligado** (fixture se download falhar) | reclamações, % resolvidas, nota, tempo |
| Instagram Graph Business Discovery | API oficial | **desligado** sem `INSTAGRAM_GRAPH_TOKEN` | followers, media_count, last_post |
| Site próprio | crawl educado + tom (Workers AI / heurística) | **ligado** (heurística offline nos testes) | tom positivo/neutro/negativo |
| Google Maps | scrape + LLM opcional | **DESLIGADO** | nota + qtd avaliações |
| Reclame Aqui | scrape + LLM opcional | **DESLIGADO** | nota, índice solução, nº reclamações |
| Instagram HTML | scrape fallback | **DESLIGADO** | contagens agregadas |

Nota **0–100** com pesos e `componentes[].resumo`; ciclo **30 dias**; fila: **food service PJ SP** primeiro.

## Travas (testadas)

- Só métricas agregadas; `stripPersonFields` remove nome/foto/texto/perfil
- 429 / captcha / 403 → **para a fonte** e registra (sem captcha solver, proxy ou rotação de IP)
- Ritmo com jitter + limite diário por fonte
- User-Agent identificado `InfoTechBI-GeoMarketBot/0.1`
- Liga/desliga: `SCRAPE_GOOGLE_MAPS`, `SCRAPE_RECLAME_AQUI`, `SCRAPE_INSTAGRAM`

## Testes MEDIDOS

`pnpm --filter @infotech/reputacao test` → **12 passed** (fixtures HTML + travas + score + fila).

## Segredos / contas para ligar

| Segredo / conta | Efeito |
| --- | --- |
| `INSTAGRAM_GRAPH_TOKEN` (+ app Meta / IG Business) | Liga Graph API |
| `SCRAPE_GOOGLE_MAPS=true` | Liga scraper Maps (risco ToS) |
| `SCRAPE_RECLAME_AQUI=true` | Liga scraper RA |
| `SCRAPE_INSTAGRAM=true` | Liga scrape HTML IG |
| Workers AI binding | Tom do site com modelo grátis |

**Fixture consumidor.gov:** `packages/reputacao/fixtures/consumidor_gov/` — URL oficial documentada; download CKAN/MJ indisponível neste ambiente.
