# Info Tech BI Geo Market

Portal de leads CNPJ + inteligência de mercado. Vertical inicial: **food service em São Paulo**.

## Stack

| Camada | Tecnologia |
| --- | --- |
| Pipeline | Python 3.12, DuckDB, Parquet |
| Motor mensal | GitHub Actions → Cloudflare R2 |
| API | Hono (Workers) + D1 (`geomarket-*`) |
| Front | React + Vite |
| Admin | `/admin` (allowlist + código) |
| Pagamento | Interface `PaymentProvider` + mock Pix |
| IA | Workers AI Free (5/dia); teto 15% neurons + soft 70% conta (fail-closed) |

## Início rápido

```bash
pnpm install
pip install -e ".[dev]"  # ou deps do pyproject

# Amostra real SP (se os ZIPs estiverem em data/raw/2026-11-real):
PYTHONPATH=. python3 scripts/gerar_metricas_admin.py --version 2026-11-real

pnpm test
pnpm --filter @infotech/web build
PORT=4317 pnpm --filter @infotech/web start
```

Abra o portal e a área admin em `/admin` (e-mail `dono@infotechbi.local` em desenvolvimento).

Pré-deploy (prefixo `geomarket-`):

```bash
pnpm predeploy
# Com token (nunca grave em arquivo):
# CF_API_TOKEN=… CF_ACCOUNT_ID=… pnpm predeploy
```

## Documentação

- `docs/ARQUITETURA.md` — desenho sem Oracle
- `docs/DEPLOY.md` — conta compartilhada InvestX, cotas, token mínimo
- `docs/RELATORIO_AREA_ADMIN.md` — números reais do painel (amostra SP)
- `docs/RELATORIO_CONSOLIDADO_MVP.md` — o que roda e o que foi medido
- `legal/` — rascunhos jurídicos

## Regras LGPD

MEI fora da venda (exclusão futura ainda é MEI). Empresário individual sem contato/titular/número. Portas **MEI zero** e **Pessoa natural** bloqueiam publicação. No admin, MEI só em contagens; sem PII de pessoa natural.
