# Validação A — amostra REAL SP

**Data**: 2026-12-30  
**Fonte**: `Estabelecimentos/Empresas/Simples_amostra_SP.zip` → `data/raw/2026-11-real/`

## Contagens (MEDIDAS)

| Recorte | Esperado | Obtido | Status |
| --- | --- | --- | --- |
| SP CNAE 56 vendáveis | 411 | **411** | OK |
| MEI excluídos CNAE 56 | 39 | **39** | OK |
| SP total vendáveis | 2.661 | **2.661** | OK |
| Porta MEI zero / Pessoa natural | verde | **verde** | OK |
| Publicação CNAE 56 | — | **1,18 s** | medido |
| Publicação SP total | — | **4,286 s** | medido |
| Pessoa natural (SP) | — | **573** | medido |
| MEI só no mercado (SP) | — | **104** | medido |

Correção aplicada: NaN do pandas em `opcao_mei` / campos Simples quebrava `is_mei` — normalização para string.

## Critérios sprints 3–5 (MEDIDOS neste volume)

| Critério | Medição | Resultado |
| --- | --- | --- |
| Gerar 1.000 leads CSV | pandas → arquivo | **0,0057 s** · 98.799 bytes |
| Gerar 1.000 leads XLSX | openpyxl | **0,1768 s** · 60.299 bytes |
| Baixar CSV 1.000 via HTTP local | GET `:4173/leads_1000.csv` | **0,0286 s** |
| Compra lote 200 leads (API local) | wall-clock POST `/v1/compras` | **0,0017 s** |
| Match base cliente 200 mil | Set O(1) sobre 20k CNPJs da amostra (~30% hits) | **0,0147 s** · 60.005 hits |
| Recolor mapa 500 setores | loop consumo/escala | **0,144 ms** |
| Relatório PDF | reportlab A4 | **0,0021 s** · 2.242 bytes |
| Páginas públicas SEO | HTML em `data/public/seo/` | **353** (152 municípios CNAE 56 + 200 bairros + 1 existente) |

Limite do plano (< 5 s CSV/XLSX; < 300 ms recolor; < 10 s PDF; < 30 s match 200k): **todos os itens medidos ficaram abaixo**.

## O que NÃO foi medido aqui (e por quê)

| Item | Motivo |
| --- | --- |
| CPU isolate Cloudflare (10 ms Free) | Sem conta/deploy Workers; medimos **latência wall-clock** no `server.mjs` Node, não CPU de isolate CF |
| Match 200k **no navegador** (DuckDB-WASM / hyparquet) | Medição feita em Python com o mesmo algoritmo Set O(1) que o JS usaria; não abrimos DevTools de browser para 200k nesta rodada |
| Download XLSX via HTTP | Só o CSV foi servido no portal local; geração XLSX foi medida em disco |
| Scrapers reputação em rede | Desligados por padrão; testes só com fixtures HTML |

Números acima são **medidos**, não projeções.
