# Fase 2 — Mapa + portal (Brasil)

## O que foi entregue

- **Worker** lê o pacote nacional: prévia, orçamento/compra por linhas, partes cifradas, dedupe, listas, login por e-mail/código, painel admin e robôs.
- **Portal** mobile-first sobre os dados de nov/2026: busca (lista / mapa / mercado), carrinho, créditos (Pix simulado), compras com Excel/CSV, Minha base, consultor, conta, listas salvas, ajuda, termos, privacidade, admin.
- **Mapa Leaflet** + OpenFreeMap: bolhas UF→cidade→bairro, PMTiles de áreas (renda/população/consumo/oportunidade) e pontos na rua; seleção por bairro, setor, raio e desenho.
- **SEO estático**: hub `/cidades`, 27 UFs, municípios e ~segmentos nas maiores cidades (8.547 páginas HTML, sem JS nas de cidade); redirecionamentos dos endereços antigos de SP.
- **Build**: `scripts/dados.mjs` embute o pacote em `dist/dados` e `dist/privado` (hardlinks).

## Medidas

| Item | Valor |
|------|--------|
| Pacote embutido no build | 7.896 arquivos (versão 2026-11) |
| Páginas geradas | 8.547 (8.541 no sitemap) |
| Redirecionamentos | 1.295 |
| e2e | **28/28** (celular + desktop, axe WCAG AA) |
| Exemplo Campinas × queijos | 4.660 compradores; mapa com cor de consumo |

## Artefatos

- Screenshots e2e: `/opt/cursor/artifacts/fase2-e2e/`
- Mapa com consumo: `/opt/cursor/artifacts/fase2-mapa-consumo.png` (se copiado)
- Site local de teste: porta 8791 (`/tmp/reiniciar.sh`)

## Como rodar local

```bash
pnpm build:web          # monta o site + dados do ~/geomarket-dados/pacotes
node scripts/preparar-local.mjs
cd apps/api && npx wrangler dev --local --ip 127.0.0.1 --port 8791
SITE=http://127.0.0.1:8791 pnpm --filter @infotech/web e2e
```

A chave AES está em `~/geomarket-dados/chave-dos-dados.txt` (modo 0600); `preparar-local` copia para `.dev.vars`.

## Limitações conhecidas

- Filtros site/nota/sanção quase sempre zerados até a fase 3 (enriquecimento).
- PDF de mercado é grátis na versão de teste (tabela: 490 créditos).
- Trava de 70% da conta inteira na IA fica estimada/desligada sem token de Account Analytics.
