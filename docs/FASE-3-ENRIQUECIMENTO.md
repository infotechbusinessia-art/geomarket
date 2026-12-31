# Fase 3 — Enriquecimento A–E

## Código

| Frente | Módulo | Comportamento |
|--------|--------|----------------|
| A | `enriquecimento/a_lote.py` | CEIS/CNEP (Portal da Transparência) + PGFN se CSV local; OSM opcional |
| B | `enriquecimento/b_sites.py` | Site pelo domínio do e-mail + schema.org (horário, redes, cardápio) |
| C | `enriquecimento/c_ia.py` | Gemini/Groq por env; desligado sem chave; heurística local de fallback |
| D | `enriquecimento/d_reputacao.py` | Scraping só com `SCRAPE_*=true`; para em 429/captcha |
| E | `enriquecimento/orquestra.py` | Merge em `atual.parquet`, prioridade, progresso → `/api/robos/progresso` |

CLI: `python -m geomarket enriquecer --ufs SP --frentes A,B,C,D --limite-b 40`  
Workflow: `.github/workflows/enriquecimento.yml` (matriz 27 UFs, 4 em paralelo).

Testes: `tests/geomarket/test_enriquecimento.py` (6 passing).

## Passada real limitada (VM, food service SP)

| Frente | Amostra | Resultado | Velocidade |
|--------|---------|-----------|------------|
| A | 5.000 CNPJs food service SP | 3 com sanção/dívida (CEIS/CNEP) | listas em segundos |
| B | 15 e-mails (domínio próprio primeiro) | **7 sites no ar** (47%) | ~9 empresas/min |
| C | — | desligada (sem `GEMINI_API_KEY` / `GROQ_API_KEY`) | — |
| D | — | desligada (`SCRAPE_*` off por padrão) | — |

Arquivo: `~/geomarket-dados/enriquecimento/atual.parquet` (10 linhas após merge).

Telefone/e-mail/MX (A3–A4) já vêm da Receita no pipeline da fase 1 (contadores em `admin.json`).

## O que você precisa configurar

- Secrets Actions: `DADOS_TOKEN`, `GEOMARKET_DATA_KEY`, `ROBO_TOKEN` (opcional)
- Opcionais: `GEMINI_API_KEY`, `GROQ_API_KEY`, `INSTAGRAM_GRAPH_TOKEN`
- Vars: `GEOMARKET_REPO_DADOS`, `GEOMARKET_API_URL`, `SCRAPE_GOOGLE_MAPS` etc. (só ligue se aceitar o risco de bloqueio)
