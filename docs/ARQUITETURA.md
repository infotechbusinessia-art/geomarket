# Arquitetura — Info Tech BI Geo Market

## Visão

Portal de leads CNPJ + inteligência de mercado. Vertical inicial: **food service em SP**.  
Infra de lançamento: **Cloudflare Free** (Workers, R2, D1, KV, Workers AI) + **GitHub Actions** como motor mensal.

## O que mudou (dez/2026)

- **Oracle Free Tier fora do plano** — Oracle não aceita pessoa física no Brasil e ainda não há CNPJ.
- Motor mensal: **GitHub Actions** (`ubuntu-latest`, cron + `workflow_dispatch`), streaming, apaga cada ZIP após processar, publica no **R2** via API S3.
- Contêiner **multi-arch** (amd64/arm64) permanece como **motor reserva** (PC do dono / outra VM).
- Deploy Cloudflare: **não automatizado neste ambiente** — ver `docs/DEPLOY.md`.

```text
Receita Federal (WebDAV)
        │
        ▼
GitHub Actions (ETL Python + DuckDB)
        │  Parquet / blobs / cubos / SEO HTML
        ▼
Cloudflare R2  ←── range requests ──→  Navegador (React + MapLibre)
        ▲
Worker Hono (auth, carteira, Pix mock, HKDF, IA grátis)
        │
       D1 (contas, lotes, ledger)
```

## Pacotes do monorepo

| Caminho | Papel |
| --- | --- |
| `src/cnpj_etl/` | Pipeline Python (Sprint 1–2) |
| `packages/core` | CNPJ, preços, cripto HKDF/AES-GCM, regra MEI |
| `packages/mercado` | Estimativa de consumo |
| `apps/api` | Worker Hono |
| `apps/web` | Front React + Vite |
| `fixtures/` | Amostras compactas RFB + Censo/POF |
| `.github/workflows/monthly-etl.yml` | Carga mensal → R2 |

## Regras LGPD inegociáveis

1. MEI fora da base vendável (exclusão futura ainda é MEI ativo)
2. Empresário individual (`2135`): sem telefone, e-mail, nome do titular, número; geo só bairro/setor
3. Sem sócio PF; CPF embutido em nome removido
4. Portas **MEI zero** e **Pessoa natural** bloqueiam publicação
5. CNPJ alfanumérico (A–Z) com DV oficial
