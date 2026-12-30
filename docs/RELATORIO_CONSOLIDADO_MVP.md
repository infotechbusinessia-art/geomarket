# Relatório consolidado — MVP Info Tech BI Geo Market

**Data**: 2026-12-30 · Sprints 1–6

## O que roda localmente

Fluxo ponta a ponta:

1. Fixtures RFB → pipeline → artefatos em `data/public/`
2. API (Hono / server.mjs) → carteira, Pix mock, compra, chaves, IA
3. Front → landing, leads, carrinho, carteira, mapa de mercado, página pública

### Como rodar

```bash
# Dependências
pip install duckdb pandas pyarrow requests cryptography boto3
pnpm install

# Dados públicos a partir das fixtures
PYTHONPATH=. python3 scripts/gerar_fixtures_sp.py
PYTHONPATH=. python3 scripts/publish_public_from_duckdb.py \
  --month 2026-11 --raw-dir ./fixtures/receita --processed-dir ./data/public --uf SP

# Testes
PYTHONPATH=. python3 -m pytest tests/ -q
pnpm test

# App unificado (API + front)
pnpm --filter @infotech/web build
PORT=4173 pnpm --filter @infotech/web start
# Abra http://127.0.0.1:4173

# Ou separado:
# pnpm --filter @infotech/api dev    # :8787
# pnpm --filter @infotech/web dev    # :4173 com proxy
```

## Resultados MEDIDOS dos testes

| Suite | Resultado |
| --- | --- |
| Pytest LGPD/CNPJ (Sprint 1) | **61 passed** (histórico Sprint 1) |
| Publicação fixtures Sprint 2 | **13** vendáveis, **2** MEI só no mercado, portas verdes, **0,126 s** |
| `@infotech/core` | **9 passed** |
| `@infotech/mercado` | **1 passed** |
| `@infotech/api` | **4 passed** |
| `@infotech/web` | **2 passed** |
| Build web | OK (JS gzip ~59 kB) |

## O que precisa de conta/segredo para ir ao ar

| Item | Para quê |
| --- | --- |
| Conta Cloudflare Free | Workers, D1, R2, KV, Workers AI |
| Secrets Worker | `VERSION_SECRET`, `MOCK_WEBHOOK_SECRET` (+ PSP depois) |
| Secrets GitHub Actions | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` |
| Domínio | Registro.br / DNS |
| CNPJ + PSP Pix | Mercado Pago ou Asaas (adaptador real atrás da interface) |
| e-CNPJ A1 | NFS-e real (hoje só mock) |

Passo a passo: **`docs/DEPLOY.md`**. Este agente **não** faz deploy Cloudflare.

## Arquitetura (pós-Oracle)

Motor mensal = **GitHub Actions** (não Oracle). Reserva = contêiner multi-arch no PC do dono. Borda = Cloudflare Free.

## Pendências conhecidas

- Volume completo SP na Actions (secrets + disco)
- Parquet/hyparquet e PMTiles no browser
- Match de base 200k, relatório PDF, axe a11y
- Advogado nos rascunhos `legal/`
- Amostras SP 20k originais ausentes neste workspace (fixtures compactas no lugar)
