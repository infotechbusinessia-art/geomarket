# Info Tech BI Geo Market

Portal de leads CNPJ + inteligência de mercado. Vertical inicial: **food service em São Paulo**.

## Stack

| Camada | Tecnologia |
| --- | --- |
| Pipeline | Python 3.12, DuckDB, Parquet |
| Motor mensal | GitHub Actions → Cloudflare R2 |
| API | Hono (Workers) + D1 |
| Front | React + Vite |
| Pagamento | Interface `PaymentProvider` + mock Pix |
| IA | Workers AI Free (5/dia); Pro atrás de flag |

## Início rápido

```bash
pnpm install
pip install -e ".[dev]"  # ou deps do pyproject

PYTHONPATH=. python3 scripts/gerar_fixtures_sp.py
PYTHONPATH=. python3 scripts/publish_public_from_duckdb.py \
  --month 2026-11 --raw-dir ./fixtures/receita --processed-dir ./data/public --uf SP

pnpm test
pnpm --filter @infotech/web build
PORT=4173 pnpm --filter @infotech/web start
```

Abra `http://127.0.0.1:4173`.

## Documentação

- `docs/ARQUITETURA.md` — desenho sem Oracle
- `docs/DEPLOY.md` — Cloudflare, secrets, PSP
- `docs/RELATORIO_CONSOLIDADO_MVP.md` — o que roda e o que foi medido
- `docs/RELATORIO_SPRINT2.md` … `SPRINT6.md` — aceite por sprint
- `legal/` — rascunhos jurídicos

## Regras LGPD

MEI fora da venda (exclusão futura ainda é MEI). Empresário individual sem contato/titular/número. Portas **MEI zero** e **Pessoa natural** bloqueiam publicação.
