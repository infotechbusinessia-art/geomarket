import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  CREDIT_PACKAGES,
  deriveLeadKey,
  type Nivel,
  type PacoteId,
} from "@infotech/core";
import { MemoryDb, type AppDb } from "./db/memory.js";
import {
  MercadoPagoStubProvider,
  MockNfseProvider,
  MockPaymentProvider,
} from "./payments/mock.js";
import type { PaymentProvider } from "./payments/types.js";
import {
  creditLote,
  creditsForLead,
  debitCredits,
  ensureDemoAccount,
  getSaldo,
  packageMeta,
} from "./wallet.js";

export type Env = {
  DB?: D1Database;
  PUBLIC_BUCKET?: R2Bucket;
  KV?: KVNamespace;
  AI?: Ai;
  ENVIRONMENT?: string;
  PAYMENT_PROVIDER?: string;
  FEATURE_IA_PRO?: string;
  DATA_VERSION?: string;
  PUBLIC_DATA_BASE_URL?: string;
  VERSION_SECRET?: string;
  MOCK_WEBHOOK_SECRET?: string;
};

type Variables = {
  db: AppDb;
  contaId: string;
  usuarioId: string;
};

const memorySingleton = new MemoryDb();

function getDb(env: Env): AppDb {
  return env.DB ?? memorySingleton;
}

function getProvider(env: Env): PaymentProvider {
  const secret = env.MOCK_WEBHOOK_SECRET ?? "dev-mock-webhook-secret";
  if ((env.PAYMENT_PROVIDER ?? "mock") === "mercadopago") {
    return new MercadoPagoStubProvider();
  }
  return new MockPaymentProvider(secret);
}

function refuseCrossSite(c: { req: { header: (n: string) => string | undefined } }) {
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return true;
  }
  return false;
}

export function createApp(env: Env = {}) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();

  app.use("*", cors({ origin: (o) => o ?? "*", credentials: true }));

  app.use("*", async (c, next) => {
    const db = getDb(c.env ?? env);
    const contaId = await ensureDemoAccount(db);
    c.set("db", db);
    c.set("contaId", contaId);
    c.set("usuarioId", "user-demo");
    await next();
  });

  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "infotech-geo-market-api",
      version: (c.env ?? env).DATA_VERSION ?? "2026-11",
      payment: (c.env ?? env).PAYMENT_PROVIDER ?? "mock",
      iaPro: (c.env ?? env).FEATURE_IA_PRO === "true",
    }),
  );

  app.get("/v1/pacotes", (c) => c.json({ pacotes: Object.values(CREDIT_PACKAGES) }));

  app.get("/v1/carteira", async (c) => {
    const db = c.get("db");
    const contaId = c.get("contaId");
    const saldo = await getSaldo(db, contaId);
    const lotes = await db
      .prepare(
        "SELECT id, origem, inicial, restante, expira_em FROM credito_lote WHERE conta_id = ? ORDER BY expira_em ASC",
      )
      .bind(contaId)
      .all();
    const extrato = await db
      .prepare(
        "SELECT id, delta, tipo, produto, referencia, criado_em FROM ledger WHERE conta_id = ? ORDER BY criado_em DESC LIMIT ?",
      )
      .bind(contaId, 50)
      .all();
    return c.json({ saldo, lotes: lotes.results, extrato: extrato.results });
  });

  app.post("/v1/pagamentos/pix", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const body = await c.req.json<{ pacoteId: PacoteId; idem?: string }>();
    const pacote = packageMeta(body.pacoteId);
    if (!pacote) return c.json({ error: "Pacote inválido" }, 400);

    const db = c.get("db");
    const contaId = c.get("contaId");
    const idem = body.idem ?? crypto.randomUUID();
    const provider = getProvider(c.env ?? env);
    const charge = await provider.createPixCharge({
      contaId,
      pacoteId: pacote.id,
      valorCentavos: Math.round(pacote.priceReais * 100),
      creditos: pacote.credits,
      idempotencyKey: idem,
    });

    await db
      .prepare(
        "INSERT INTO pagamento (id, conta_id, provedor, externo_id, valor_centavos, pacote, status, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        charge.id,
        contaId,
        provider.name,
        charge.externoId,
        charge.valorCentavos,
        pacote.id,
        charge.status,
        Math.floor(Date.now() / 1000),
      )
      .run();

    return c.json({
      pagamentoId: charge.id,
      externoId: charge.externoId,
      qrCode: charge.qrCode,
      copiaECola: charge.copiaECola,
      expiraEm: charge.expiraEm,
      valorCentavos: charge.valorCentavos,
      creditos: pacote.credits,
      provedor: provider.name,
    });
  });

  app.post("/v1/webhooks/:provedor", async (c) => {
    const provedor = c.req.param("provedor");
    const raw = await c.req.text();
    const provider = getProvider(c.env ?? env);
    if (provedor !== provider.name && provedor !== "mock") {
      return c.json({ error: "Provedor não suportado" }, 400);
    }
    let event;
    try {
      event = await provider.verifyWebhook(c.req.raw.headers, raw);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 401);
    }

    const db = c.get("db");
    const pag = await db
      .prepare("SELECT * FROM pagamento WHERE externo_id = ?")
      .bind(event.externoId)
      .first<{
        id: string;
        conta_id: string;
        pacote: PacoteId;
        status: string;
      }>();
    if (!pag) return c.json({ error: "Pagamento não encontrado" }, 404);

    await db
      .prepare("UPDATE pagamento SET status = ?, atualizado_em = ? WHERE externo_id = ?")
      .bind(event.status, Math.floor(Date.now() / 1000), event.externoId)
      .run();

    if (event.status === "approved") {
      const meta = packageMeta(pag.pacote);
      const result = await creditLote(db, {
        contaId: pag.conta_id,
        origem: "compra",
        creditos: meta.credits,
        diasValidade: 365,
        pagamentoId: pag.id,
        idem: `pix:${event.externoId}`,
        produto: `pacote_${pag.pacote}`,
      });
      const nfse = new MockNfseProvider();
      const nota = await nfse.emitir({
        pagamentoId: pag.id,
        valorCentavos: meta.priceReais * 100,
        tomadorCnpj: "12ABC34501DE35",
        descricao: `Pacote ${pag.pacote}`,
      });
      return c.json({ credited: !result.duplicated, duplicated: result.duplicated, nfse: nota });
    }
    return c.json({ credited: false, status: event.status });
  });

  /** Atalho de sandbox: aprova o Pix mock sem PSP real */
  app.post("/v1/pagamentos/:id/simular-aprovacao", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const id = c.req.param("id");
    const db = c.get("db");
    const pag = await db
      .prepare("SELECT * FROM pagamento WHERE id = ?")
      .bind(id)
      .first<{ id: string; externo_id: string; pacote: PacoteId; conta_id: string }>();
    if (!pag) return c.json({ error: "Não encontrado" }, 404);

    const provider = getProvider(c.env ?? env) as MockPaymentProvider;
    const body = JSON.stringify({ externo_id: pag.externo_id, status: "approved" });
    const sig =
      "sign" in provider && typeof provider.sign === "function"
        ? await provider.sign(body)
        : "";
    const headers = new Headers({ "x-mock-signature": sig });
    const event = await provider.verifyWebhook(headers, body);

    await db
      .prepare("UPDATE pagamento SET status = ?, atualizado_em = ? WHERE externo_id = ?")
      .bind(event.status, Math.floor(Date.now() / 1000), event.externoId)
      .run();
    const meta = packageMeta(pag.pacote);
    const result = await creditLote(db, {
      contaId: pag.conta_id,
      origem: "compra",
      creditos: meta.credits,
      diasValidade: 365,
      pagamentoId: pag.id,
      idem: `pix:${event.externoId}`,
      produto: `pacote_${pag.pacote}`,
    });
    return c.json({ ok: true, credited: !result.duplicated, saldo: await getSaldo(db, pag.conta_id) });
  });

  app.post("/v1/compras", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const body = await c.req.json<{
      itens: Array<{ lead_id: number; nivel: Nivel; pessoa_natural?: boolean }>;
      idem: string;
    }>();
    if (!body.itens?.length || body.itens.length > 200) {
      return c.json({ error: "Lote deve ter 1 a 200 leads" }, 400);
    }

    const db = c.get("db");
    const contaId = c.get("contaId");
    const usuarioId = c.get("usuarioId");
    const versao = (c.env ?? env).DATA_VERSION ?? "2026-11";

    let total = 0;
    for (const item of body.itens) {
      total += creditsForLead(item.nivel, Boolean(item.pessoa_natural));
    }

    const compraId = crypto.randomUUID();
    const debit = await debitCredits(db, {
      contaId,
      usuarioId,
      creditos: total,
      produto: "lead_essencial",
      referencia: compraId,
      idem: body.idem,
    });
    if (!debit.ok) return c.json({ error: debit.error }, 402);

    const secretHex = (c.env ?? env).VERSION_SECRET ?? null;
    const secret = secretHex
      ? hexToBytes(secretHex)
      : await sha256(`dev-secret-${versao}`);

    const chaves: Array<{ lead_id: number; nivel: Nivel; key_b64: string }> = [];
    try {
      for (const item of body.itens) {
        const key = await deriveLeadKey(
          secret,
          versao,
          String(item.lead_id),
          item.nivel,
        );
        const raw = await crypto.subtle.exportKey("raw", key);
        chaves.push({
          lead_id: item.lead_id,
          nivel: item.nivel,
          key_b64: bytesToB64(new Uint8Array(raw)),
        });
      }
    } catch (err) {
      return c.json({ error: `Falha ao derivar chaves: ${(err as Error).message}` }, 500);
    }

    await db
      .prepare(
        "INSERT INTO compra (id, conta_id, usuario_id, versao, filtros_json, qtd_leads, creditos, bitmap_key, chaves_json, criada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        compraId,
        contaId,
        usuarioId,
        versao,
        JSON.stringify({}),
        body.itens.length,
        total,
        `compras/${contaId}/${compraId}.roar`,
        JSON.stringify(chaves),
        Math.floor(Date.now() / 1000),
      )
      .run();

    return c.json({
      compraId,
      creditos: total,
      chaves,
      saldo: await getSaldo(db, contaId),
    });
  });

  app.get("/v1/compras/:id/chaves", async (c) => {
    const db = c.get("db");
    const row = await db
      .prepare("SELECT chaves_json, creditos, qtd_leads FROM compra WHERE id = ?")
      .bind(c.req.param("id"))
      .first<{ chaves_json: string; creditos: number; qtd_leads: number }>();
    if (!row) return c.json({ error: "Compra não encontrada" }, 404);
    return c.json({
      chaves: JSON.parse(row.chaves_json),
      creditos: row.creditos,
      qtd: row.qtd_leads,
    });
  });

  app.post("/v1/ia/mensagens", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const body = await c.req.json<{ mensagem: string }>();
    const db = c.get("db");
    const usuarioId = c.get("usuarioId");
    const dia = new Date().toISOString().slice(0, 10);
    const uso = await db
      .prepare("SELECT perguntas FROM ia_uso WHERE usuario_id = ? AND dia = ?")
      .bind(usuarioId, dia)
      .first<{ perguntas: number }>();
    const usadas = Number(uso?.perguntas ?? 0);
    if (usadas >= 5) {
      return c.json(
        {
          error: "Cota grátis esgotada (5 perguntas/dia). IA Pro está desligada (feature flag).",
          usadas,
          limite: 5,
        },
        429,
      );
    }
    if (uso) {
      await db
        .prepare("UPDATE ia_uso SET perguntas = ? WHERE usuario_id = ? AND dia = ?")
        .bind(usadas + 1, usuarioId, dia)
        .run();
    } else {
      await db
        .prepare("INSERT INTO ia_uso (usuario_id, dia, perguntas) VALUES (?, ?, ?)")
        .bind(usuarioId, dia, 1)
        .run();
    }

    const iaPro = (c.env ?? env).FEATURE_IA_PRO === "true";
    const reply = [
      "Sou o consultor grátis do Info Tech BI Geo Market.",
      `Você perguntou: “${body.mensagem.slice(0, 200)}”.`,
      "No lançamento uso só o modelo Free (Workers AI). Explorar o mapa é grátis; paga-se na entrega dos leads.",
      "MEI não entra na lista vendável — só na contagem agregada de mercado.",
      iaPro ? "IA Pro está ligada." : "IA Pro está desligada (feature flag).",
    ].join(" ");

    return c.json({
      resposta: reply,
      usadas: usadas + 1,
      limite: 5,
      modelo: "workers-ai-free",
      fontes: ["cubo local", "vitrine SP 2026-11"],
    });
  });

  app.post("/v1/assinaturas", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const body = await c.req.json<{ plano: "solo" | "radar" | "equipe" }>();
    const db = c.get("db");
    const contaId = c.get("contaId");
    const id = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO assinatura (id, conta_id, plano, status, criada_em) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(id, contaId, body.plano, "ativa", Math.floor(Date.now() / 1000))
      .run();
    const creditos = body.plano === "solo" ? 600 : body.plano === "radar" ? 1500 : 5000;
    await creditLote(db, {
      contaId,
      origem: "assinatura",
      creditos,
      diasValidade: 90,
      pagamentoId: id,
      idem: `assinatura:${id}`,
      produto: `assinatura_${body.plano}`,
    });
    return c.json({ id, plano: body.plano, status: "ativa", creditos });
  });

  app.post("/v1/assinaturas/cancelar", async (c) => {
    if (refuseCrossSite(c)) return c.json({ error: "Cross-site bloqueado" }, 403);
    const db = c.get("db");
    const contaId = c.get("contaId");
    await db
      .prepare(
        "UPDATE assinatura SET status = ?, cancelada_em = ? WHERE conta_id = ? AND status = 'ativa'",
      )
      .bind("cancelada", Math.floor(Date.now() / 1000), contaId)
      .run();
    return c.json({ ok: true, status: "cancelada" });
  });

  app.post("/v1/optout", async (c) => {
    const body = await c.req.json<{ cnpj: string; escopo?: "tudo" | "contato" }>();
    const db = c.get("db");
    await db
      .prepare(
        "INSERT INTO optout (cnpj, escopo, pedido_em, canal) VALUES (?, ?, ?, ?)",
      )
      .bind(
        body.cnpj,
        body.escopo ?? "tudo",
        Math.floor(Date.now() / 1000),
        "portal",
      )
      .run();
    return c.json({ ok: true });
  });

  return app;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function sha256(text: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return new Uint8Array(digest);
}

const app = createApp();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return createApp(env).fetch(request, env, ctx);
  },
};

export { app, memorySingleton };
