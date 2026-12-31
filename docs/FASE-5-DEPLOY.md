# Fase 5 — Pacote de deploy

## Pacote gerado nesta VM

- Pasta: `/tmp/geomarket-deploy/`
- Arquivo: `/tmp/geomarket-deploy.tar.gz` (~1,4 GB, com `/privado` embutido)
- Contém: Worker empacotado, assets Brasil 2026-11, schema D1, `deploy.sh`, staging toml

## Ensaio de smoke (local, sem Cloudflare)

```text
SMOKE OK — 12/12 em http://127.0.0.1:8791
  início, dados públicos (4,8M empresas SP), cidade SEO,
  prévia mascarada, Pix simulado, compra 1 crédito,
  arquivo por partes, compra privada, dedupe, consultor (fallback),
  admin fechado, /privado 404
```

## Apply real

Precisa do `CLOUDFLARE_API_TOKEN` do dono (Workers + D1 + AI Edit; Account Settings Read).  
Não rodamos `apply` nesta sessão: a conta Cloudflare não está nesta VM.

Comandos: ver `docs/RELATORIO_FINAL_PRODUCAO.md`.
