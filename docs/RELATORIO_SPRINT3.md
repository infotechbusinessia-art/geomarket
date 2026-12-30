# Relatório Sprint 3 — Leads (busca, mapa, carrinho)

**Data**: 2026-12-30

## Feito

- Front React+Vite (`apps/web`): landing, `/leads` com lista + mapa esquemático, carrinho Essencial com preço em R$
- Cubo/proxy `/data` e `public/leads.json` (13 leads das fixtures)
- Pacote `@infotech/core` consumido no front (preços)

## Critérios (medidos)

| Critério | Resultado |
| --- | --- |
| Build web | OK — Vite **758 ms**; JS gzip **58,64 kB** |
| Testes web | **2/2** passando |
| Leads na UI (fixture) | **13** (arquivo `public/leads.json`) |

## Pendente

- hyparquet lendo Parquet real do R2 no navegador (MVP usa JSON)
- PMTiles / MapLibre completo
- Benchmark 1.000 leads CSV/XLSX < 5 s (volume fixture insuficiente para afirmar)
