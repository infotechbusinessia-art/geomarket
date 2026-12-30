# Relatório consolidado — Validação A + Reputação B

**Data**: 2026-12-30

## A — Amostra real SP

- **411** vendáveis CNAE 56 · **39** MEI excluídos · **2.661** vendáveis SP — **exatos**
- Portas LGPD verdes; publicação SP **4,286 s**
- CSV 1.000: **0,0057 s** gerar + **0,0286 s** baixar HTTP · XLSX: **0,1768 s**
- Match 200k: **0,0147 s** · recolor 500: **0,144 ms** · PDF: **0,0021 s** · SEO: **353** páginas
- Detalhe: `docs/RELATORIO_VALIDACAO_AMOSTRA_REAL.md`

## B — Reputação Completo

- Pacote `@infotech/reputacao` + enricher Python
- Grátis: consumidor.gov (fixture), IG Graph (token), site+tom
- Scrapers Maps/RA/IG **off** por padrão; travas 429/captcha; sem PII
- **12** testes Vitest passando
- Detalhe: `docs/RELATORIO_MODULO_REPUTACAO.md`

## Desligado por padrão / precisa conta

Scrapers Google/RA/Instagram HTML; Instagram Graph sem token; Workers AI em produção; deploy Cloudflare (ver `docs/DEPLOY.md`).
