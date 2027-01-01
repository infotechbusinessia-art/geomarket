import { CREDIT_PACKAGES, CREDITOS_BONUS, type PacoteId } from "@infotech/core";
import { Hono } from "hono";
import { adminDaSessao } from "../admin/auth.js";
import { emProducao, ErroDeUso, type Contexto, type Ctx, type Env } from "../ambiente.js";
import { aprovarPagamento, type Pagamento } from "../payments/aprovar.js";
import {
  MercadoPagoStubProvider,
  MockNfseProvider,
  MockPaymentProvider,
} from "../payments/mock.js";
import type { PaymentProvider } from "../payments/types.js";
import { agora, contaExistente, garantirConta } from "../visitante.js";
import { loteDeCredito, saldoDaConta } from "../wallet.js";

const IDEM = /^[\w-]{8,64}$/;

function provedor(env: Env): PaymentProvider {
  if (env.PAYMENT_PROVIDER === "mercadopago") return new MercadoPagoStubProvider();
  if (!env.MOCK_WEBHOOK_SECRET && emProducao(env)) {
    throw new ErroDeUso(503, "Pagamento não configurado.");
  }
  return new MockPaymentProvider(env.MOCK_WEBHOOK_SECRET ?? "segredo-local");
}

function pacoteValido(id: unknown) {
  const pacote = CREDIT_PACKAGES[id as PacoteId];
  if (!pacote) throw new ErroDeUso(400, "Pacote inválido.");
  return pacote;
}

function cobranca(p: Pagamento & { valor_centavos: number }) {
  return {
    pagamentoId: p.id,
    pacote: p.pacote,
    creditos: CREDIT_PACKAGES[p.pacote].credits,
    valorCentavos: p.valor_centavos,
    status: p.status,
    simulado: true,
  };
}

async function pagamentoDoVisitante(c: Contexto, id: string) {
  const db = c.get("db");
  const conta = await contaExistente(c, db);
  const pag = conta
    ? await db
        .prepare("SELECT * FROM pagamento WHERE id = ? AND conta_id = ?")
        .bind(id, conta)
        .first<Pagamento & { valor_centavos: number }>()
    : null;
  if (!pag) throw new ErroDeUso(404, "Pagamento não encontrado.");
  return pag;
}

export const carteira = new Hono<Ctx>()
  .get("/v1/pacotes", (c) => c.json({ pacotes: Object.values(CREDIT_PACKAGES) }))

  .get("/v1/carteira", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    const admin = Boolean(await adminDaSessao(c));
    // Quem ainda não tem conta vê o bônus que receberá na primeira ação.
    if (!conta) return c.json({ saldo: CREDITOS_BONUS, extrato: [], admin });
    const { results } = await db
      .prepare(
        `SELECT tipo, produto, SUM(delta) AS delta, MIN(criado_em) AS criado_em
           FROM ledger WHERE conta_id = ? GROUP BY idem, tipo, produto
          ORDER BY criado_em DESC LIMIT 50`,
      )
      .bind(conta)
      .all();
    return c.json({ saldo: await saldoDaConta(db, conta), extrato: results, admin });
  })

  .post("/v1/pagamentos/pix", async (c) => {
    const db = c.get("db");
    const corpo = await c.req.json<{ pacoteId?: string; idem?: string }>();
    const pacote = pacoteValido(corpo.pacoteId);
    const idem = corpo.idem ?? crypto.randomUUID();
    if (!IDEM.test(idem)) throw new ErroDeUso(400, "Identificador de pagamento inválido.");

    const conta = await garantirConta(c, db);
    const pix = provedor(c.env);
    const nova = await pix.createPixCharge({
      contaId: conta,
      pacoteId: pacote.id,
      valorCentavos: pacote.priceReais * 100,
      creditos: pacote.credits,
      idempotencyKey: `${conta}_${idem}`,
    });
    await db
      .prepare(
        `INSERT INTO pagamento (id, conta_id, provedor, externo_id, valor_centavos, pacote, status, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (externo_id) DO NOTHING`,
      )
      .bind(
        nova.id,
        conta,
        pix.name,
        nova.externoId,
        nova.valorCentavos,
        pacote.id,
        nova.status,
        agora(),
      )
      .all();
    const salvo = await db
      .prepare("SELECT * FROM pagamento WHERE externo_id = ?")
      .bind(nova.externoId)
      .first<Pagamento & { valor_centavos: number }>();
    return c.json({ ...cobranca(salvo!), codigo: nova.copiaECola });
  })

  .post("/v1/pagamentos/:id/simular-aprovacao", async (c) => {
    if (provedor(c.env).name !== "mock") throw new ErroDeUso(404, "Indisponível.");
    const db = c.get("db");
    const pag = await pagamentoDoVisitante(c, c.req.param("id"));
    const resultado = await aprovarPagamento(db, pag);
    return c.json({
      ok: true,
      ...resultado,
      creditos: CREDIT_PACKAGES[pag.pacote].credits,
      saldo: await saldoDaConta(db, pag.conta_id),
    });
  })

  .post("/v1/webhooks/:provedor", async (c) => {
    const pix = provedor(c.env);
    if (c.req.param("provedor") !== pix.name) throw new ErroDeUso(404, "Provedor não suportado.");
    const corpo = await c.req.text();
    const evento = await pix.verifyWebhook(c.req.raw.headers, corpo).catch(() => {
      throw new ErroDeUso(401, "Assinatura inválida.");
    });

    const db = c.get("db");
    const pag = await db
      .prepare("SELECT * FROM pagamento WHERE externo_id = ?")
      .bind(evento.externoId)
      .first<Pagamento & { valor_centavos: number }>();
    if (!pag) throw new ErroDeUso(404, "Pagamento não encontrado.");

    if (evento.status !== "approved") {
      await db
        .prepare(
          "UPDATE pagamento SET status = ?, atualizado_em = ? WHERE id = ? AND status <> 'approved'",
        )
        .bind(evento.status, agora(), pag.id)
        .all();
      return c.json({ credited: false, status: evento.status });
    }
    const resultado = await aprovarPagamento(db, pag);
    const nfse = await new MockNfseProvider().emitir({
      pagamentoId: pag.id,
      valorCentavos: pag.valor_centavos,
      descricao: `Pacote ${pag.pacote}`,
    });
    return c.json({ ...resultado, nfse });
  })

  /** Assinaturas ainda não têm cobrança: só existem fora de produção. */
  .post("/v1/assinaturas", async (c) => {
    if (emProducao(c.env)) throw new ErroDeUso(404, "Assinaturas ainda não estão disponíveis.");
    const { plano } = await c.req.json<{ plano?: string }>();
    const creditos = { solo: 600, radar: 1500, equipe: 5000 }[plano ?? ""];
    if (!creditos) throw new ErroDeUso(400, "Plano inválido.");
    const db = c.get("db");
    const conta = await garantirConta(c, db);
    const id = crypto.randomUUID();
    await db.batch([
      db
        .prepare(
          "INSERT INTO assinatura (id, conta_id, plano, status, criada_em) VALUES (?, ?, ?, 'ativa', ?)",
        )
        .bind(id, conta, plano, agora()),
      ...loteDeCredito(db, {
        contaId: conta,
        loteId: `assinatura:${id}`,
        origem: "assinatura",
        produto: `assinatura_${plano}`,
        creditos,
        diasValidade: 90,
      }),
    ]);
    return c.json({ id, plano, status: "ativa", creditos });
  })

  .post("/v1/assinaturas/cancelar", async (c) => {
    if (emProducao(c.env)) throw new ErroDeUso(404, "Assinaturas ainda não estão disponíveis.");
    const db = c.get("db");
    await db
      .prepare(
        "UPDATE assinatura SET status = 'cancelada', cancelada_em = ? WHERE conta_id = ? AND status = 'ativa'",
      )
      .bind(agora(), await contaExistente(c, db))
      .all();
    return c.json({ ok: true, status: "cancelada" });
  });
