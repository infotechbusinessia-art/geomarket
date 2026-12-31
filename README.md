# Info Tech BI Geo Market

Portal de leads de CNPJ e inteligência de mercado para o Brasil. Pesquisa grátis no mapa; compra por créditos (Pix simulado na versão de teste).

## Rodar

Node 20+, pnpm 9. O build usa o pacote em `~/geomarket-dados/pacotes/AAAA-MM` (ou `GEOMARKET_PACOTE`). Sem ele, cai em `fixtures/pacote`.

```bash
pnpm install
pnpm build:web
pnpm preparar      # banco local + código do admin (um login, no terminal)
cd apps/api && npx wrangler dev --local --ip 127.0.0.1 --port 8791 \
  --var PUBLIC_RATE_LIMIT_PER_MIN:2000
```

A chave AES dos contatos vem de `~/geomarket-dados/chave-dos-dados.txt` (nunca no git).

## Testar

```bash
pnpm test
pnpm typecheck
SITE=http://127.0.0.1:8791 FOTOS=/tmp/fotos pnpm e2e
```

O e2e gasta o código do admin: rode `pnpm preparar` (e reinicie o Worker) antes de repetir.

## Organização

| Caminho | O que é |
| --- | --- |
| `apps/web` | Site React + Leaflet; build gera HTML por rota e por cidade |
| `apps/api` | Worker Hono: compra, créditos, listas, consultor, admin, robôs |
| `packages/core` | Preços, CNPJ, cotas, planilhas, formato do pacote |
| `packages/mercado` | Consumo POF e share |
| `packages/reputacao` | Extratores e guards de reputação (frente D) |
| `src/geomarket` | Pipeline Receita/IBGE/POF e enriquecimento |

## Dados e docs

- Pipeline: `PYTHONPATH=src python3 -m geomarket tudo --mes 2026-11`
- `docs/FASE-1-DADOS.md`, `docs/FASE-2-MAPA-PORTAL.md`, `docs/PROGRESSO_PRODUCAO.md`
- Deploy: `pnpm pack:deploy` → `deploy.sh plan|apply|smoke` com `CLOUDFLARE_API_TOKEN` inline

## Regras

- MEI só em contagem; EI sem contato; sem sócio PF; opt-out sai da venda.
- Só recursos `geomarket-*` em `*.workers.dev`; cotas próprias ≤ 20% (IA ≤ 15%).
