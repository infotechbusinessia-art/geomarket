# Info Tech BI Geo Market

Portal de empresas (CNPJ) por setor e cidade: pesquisa grátis no mapa, compra em créditos e download em Excel
ou CSV. Esta é uma **versão de teste**, com uma amostra real da Receita Federal de São Paulo e Pix simulado.

## Rodar

Precisa de Node 20 ou mais novo, pnpm e Chrome (só para o teste ponta a ponta).

```bash
pnpm install
pnpm build:web     # site em apps/web/dist
pnpm preparar      # banco local com a carga e código do admin (aparece no terminal)
pnpm dev:api       # tudo em http://127.0.0.1:8787, igual à produção
```

`pnpm preparar` usa `data/private/2026-11-real/carga.sql`, que não vai para o git porque tem os contatos das
empresas. Para gerar o arquivo a partir do banco DuckDB do pipeline:

```bash
PYTHONPATH=. python3 scripts/gerar_dados_site.py
```

Para mexer na interface com recarga automática, deixe `pnpm dev:api` aberto e rode `pnpm dev:web`.

## Testar

```bash
pnpm test                                    # regras de negócio, API e deploy
pnpm typecheck
pnpm --filter @infotech/api dev:e2e          # servidor com limite por minuto maior
FOTOS=/tmp/fotos pnpm e2e                    # fluxo completo no celular e no computador
```

O teste ponta a ponta gasta o código do admin e faz compras no banco local: rode `pnpm preparar` antes de
repetir.

## Como está organizado

| Caminho | O que é |
| --- | --- |
| `apps/web` | Site em React. O build gera uma página HTML por rota e por cidade |
| `apps/api` | Worker (Hono): busca, créditos, compras, comparação de base, consultor e admin |
| `packages/core` | Preços, CNPJ, cotas, contagens e geração de planilhas |
| `packages/mercado`, `packages/reputacao` | Módulos de mercado e reputação, ainda fora do site |
| `src/cnpj_etl` | Pipeline Python + DuckDB que lê os arquivos da Receita |
| `scripts` | Geração dos dados do site, das métricas e do pacote de deploy |

## Regras de dados

- MEI nunca é vendido nem listado: entra só em contagens.
- Empresário individual sai sem telefone, sem e-mail e com CNPJ parcial.
- Nenhum dado de sócio pessoa física.
- Empresa que pede remoção sai da busca e dos arquivos, inclusive nas próximas cargas.

## Documentação

- [`docs/DEPLOY.md`](docs/DEPLOY.md): publicar na Cloudflare e os limites de uso
- [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md): como as partes se encaixam
- [`legal/`](legal): rascunhos jurídicos
