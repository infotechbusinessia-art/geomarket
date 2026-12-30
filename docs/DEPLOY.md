# Deploy — Info Tech BI Geo Market

Este ambiente **não faz deploy** na Cloudflare. Siga os passos abaixo na conta do dono.

## 1. Recursos Cloudflare (plano Free)

Crie na conta:

| Recurso | Nome sugerido | Binding |
| --- | --- | --- |
| Worker | `infotech-geo-market-api` | — |
| D1 | `infotech-geo-market` | `DB` |
| R2 | `infotech-geo-market-public` | `PUBLIC_BUCKET` |
| KV | `infotech-geo-market-kv` | `KV` |
| Workers AI | binding `AI` | `AI` |

Atualize os IDs em:

- `apps/api/wrangler.toml`
- `infra/wrangler.toml` (espelho)

## 2. Segredos do Worker

```bash
cd apps/api
npx wrangler d1 migrations apply infotech-geo-market --local   # teste
npx wrangler d1 migrations apply infotech-geo-market           # prod
echo "<hex 32 bytes>" | npx wrangler secret put VERSION_SECRET
echo "<secret webhook>" | npx wrangler secret put MOCK_WEBHOOK_SECRET
# Quando houver PSP real:
# npx wrangler secret put MP_ACCESS_TOKEN
# Reputação / Instagram Graph (opcional):
# npx wrangler secret put INSTAGRAM_GRAPH_TOKEN
```

Variáveis (`[vars]`):

- `PAYMENT_PROVIDER=mock` (ou `mercadopago` quando configurado)
- `FEATURE_IA_PRO=false`
- `DATA_VERSION=YYYY-MM`
- `PUBLIC_DATA_BASE_URL=https://<r2-public-domain>`
- Scrapers reputação (**off** por padrão): só ligue se aceitar o risco ToS — `SCRAPE_GOOGLE_MAPS`, `SCRAPE_RECLAME_AQUI`, `SCRAPE_INSTAGRAM`

## 3. Segredos do GitHub (ETL mensal)

No repositório → Settings → Secrets:

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET` (= `infotech-geo-market-public`)

Dispare **Actions → ETL mensal Receita → R2 → Run workflow**.  
Sem esses secrets o workflow **encerra com mensagem clara** e não publica.

## 4. Front (assets no Worker ou Pages)

```bash
pnpm --filter @infotech/web build
# Opção A: Cloudflare Pages no diretório apps/web/dist
# Opção B: assets do Worker (wrangler [assets])
```

## 5. Domínio

1. Comprar domínio (Registro.br / outro) — tarefa do dono  
2. Apontar DNS para Workers/Pages  
3. Ativar HTTPS automático

## 6. Pagamento real

1. Abrir CNPJ e conta no PSP (Mercado Pago ou Asaas)  
2. Implementar adaptador real atrás de `PAYMENT_PROVIDER` (stub já existe)  
3. Configurar webhook `POST /v1/webhooks/<provedor>` com assinatura  
4. NFS-e: trocar `MockNfseProvider` pela API do Emissor Nacional (e-CNPJ A1)

## 7. Checklist pré-venda do primeiro lead

- [ ] Portas MEI zero e Pessoa natural verdes na última carga  
- [ ] Opt-out público no ar  
- [ ] Termos/privacidade/LIA revisados por advogado (ou risco aceito formalmente)  
- [ ] Encarregado publicado  
- [ ] Pix real testado em sandbox e produção  
- [ ] Domínio e marca conferidos (INPI / Registro.br)
