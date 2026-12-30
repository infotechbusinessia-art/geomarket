# Relatório Sprint 4 — Carteira e pagamento

**Data**: 2026-12-30

## Feito

- API Hono (`apps/api`): carteira, Pix mock assinado, webhook idempotente, compras com chaves HKDF, NFS-e mock, opt-out
- Adaptador `PaymentProvider` + stub Mercado Pago
- Tela `/carteira` com pacotes e simulação de aprovação
- Migração D1 `0001_init.sql`

## Critérios (medidos)

| Critério | Resultado |
| --- | --- |
| Testes API carteira/pix/compra/assinatura | **4/4** passando |
| Bônus inicial | **25** créditos |
| Webhook duplicado | não credita 2× (`duplicated: true`) |
| Compra 2 leads | debita **2**; saldo **23** |
| Cancelar assinatura | 1 chamada → `cancelada` |

## Pendente

- Match/expurgo de base 200 mil no navegador
- PSP real (sem CNPJ)
- Bitmap Roaring no R2
