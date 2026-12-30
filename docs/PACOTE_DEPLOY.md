# Pacote de deploy TESTE (Pix simulado) — v2

## Artefato

`/opt/cursor/artifacts/geomarket-deploy.tar.gz`

```bash
tar -xzf geomarket-deploy.tar.gz && cd geomarket-deploy
CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply   # idempotente (seed só se lead_vitrine < 2000)
./deploy.sh smoke https://geomarket-api.<subdomain>.workers.dev
```

## Correções v2

1. **Pix mock sem self-fetch** — `simular-aprovacao` aprova in-process (`approveMockPayment`); Assets com `run_worker_first=true` (evita 1042).
2. **Cotas sem CF_API_TOKEN** — cap 15% via `cota_uso_dia`; soft 70% só com analytics (senão inativo).
3. **Tar +x** — `node_modules/.bin/*` e `deploy.sh` com mode 755; `deploy.sh` ainda faz `chmod` no start.
4. **Seed idempotente** — schema sempre; seed SP só se `COUNT(lead_vitrine) < 2000`.
5. **Sem secret CF_API_TOKEN** no Worker.

## Recursos

`geomarket-api` · `geomarket-db` · `geomarket-kv` · R2 opcional (`geomarket-public`)
