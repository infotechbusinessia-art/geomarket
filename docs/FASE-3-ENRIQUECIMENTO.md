# Fase 3 — Enriquecimento A–E

## Código

| Frente | Módulo | Comportamento |
|--------|--------|----------------|
| A | `enriquecimento/a_lote.py` | CEIS/CNEP (Portal da Transparência) + PGFN se CSV local; OSM opcional |
| B | `enriquecimento/b_sites.py` | Site pelo domínio do e-mail + schema.org (horário, redes, cardápio) |
| C | `enriquecimento/c_ia.py`, `cardapio.py`, `ia.py` | Cardápio, preços e subtipo pelo próprio site. IA (Gemini → Groq) só na dúvida; sem chave ou sem cota, segue sem ela |
| D | `enriquecimento/d_reputacao.py` | Scraping só com `SCRAPE_*=true`; para em 429/captcha |
| E | `enriquecimento/orquestra.py`, `deposito.py`, `estado.py` | Fila que avança, uma parte cifrada por UF e um só job que junta |
| Admin | `enriquecimento/envio.py` | Manda o resultado ao D1 e traz correções e pedidos do `/admin` |

CLI: `python -m geomarket enriquecer --ufs SP --frentes A,B,C,D --limite-b 40`  
Workflow: `.github/workflows/enriquecimento.yml` (3 UFs por execução, em rodízio, 4 vezes por dia).

Testes: `uv run --with pytest pytest tests/geomarket`.

## Ida e volta com o admin

1. O job `juntar` grava o arquivo cifrado e só depois manda ao Worker (`POST /api/robos/enriquecimento`) até 400 empresas, em lotes de 50. O que não couber, ou falhar, espera em `admin-fila.parquet.aes`.
2. Vão as empresas que passaram pelas frentes B, C ou D, as com sanção e as pedidas. A frente A confere milhares por execução e, sozinha, gastaria a cota de gravação do D1.
3. Nunca vão: empresário individual, MEI, telefone, e-mail e WhatsApp. O admin lê o cadastro no registro cifrado, pela posição da empresa.
4. `GET /api/robos/pendencias` traz as correções de subtipo, que vencem qualquer leitura, e os pedidos de reprocessamento, que passam na frente da fila. A UF com mais pedidos entra no lugar de uma das três do rodízio.
5. Sem `GEOMARKET_API_URL` e `ROBO_TOKEN`, os robôs trabalham igual e o admin fica sem os dados.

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

- Secrets Actions: `DADOS_TOKEN`, `GEOMARKET_DATA_KEY`, `ROBO_TOKEN` (o mesmo segredo no Worker; sem ele o admin não recebe os dados)
- Opcionais: `GEMINI_API_KEY`, `GROQ_API_KEY`, `INSTAGRAM_GRAPH_TOKEN`
- Vars: `GEOMARKET_REPO_DADOS`, `GEOMARKET_API_URL`, `SCRAPE_GOOGLE_MAPS` etc. (só ligue se aceitar o risco de bloqueio)
