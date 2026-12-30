# Relatório Sprint 5 — Mapa de mercado

**Data**: 2026-12-30

## Feito

- Página `/mercado` com `estimateConsumo` (`@infotech/mercado`)
- Fixtures `fixtures/censo/setores_sp_amostra.json` e `fixtures/mercado/coef_pof_food_sp.json`
- Cubo de mercado com MEI separado na publicação Sprint 2
- Texto de UI: MEI só como agregado

## Critérios (medidos)

| Critério | Resultado |
| --- | --- |
| Teste `estimateConsumo` | **1/1** passando (pacote mercado) |
| Setores na fixture Censo | **5** bairros SP |
| Categorias POF fixture | **3** |
| MEI no cubo publicado (fixtures) | **2** só em `mercado/cubo_estab` |

## Pendente

- Download real malha IBGE / POF SIDRA (ambiente: fixtures documentadas)
- Relatório PDF 490 créditos
- Recoloração < 300 ms em malha grande (não medido — só amostra)
