/**
 * Servidor único (front estático + API Hono em memória) para preview / publish-app.
 * Em Cloudflare, use apps/api via Wrangler — ver docs/DEPLOY.md.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(__dirname, "dist");
const dataPublic = path.resolve(__dirname, "../../data/public");
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "0.0.0.0";

// --- mini banco / carteira ---
const db = {
  saldo: 25,
  lotes: [{ id: "bonus", origem: "bonus", inicial: 25, restante: 25, expira_em: Math.floor(Date.now() / 1000) + 30 * 86400 }],
  extrato: [{ id: "1", delta: 25, tipo: "credito", produto: "bonus", criado_em: Math.floor(Date.now() / 1000) }],
  pagamentos: new Map(),
  compras: new Map(),
  ia: new Map(),
  assinatura: null,
};

const PACOTES = {
  inicial: { id: "inicial", priceReais: 49, credits: 500 },
  profissional: { id: "profissional", priceReais: 149, credits: 1800 },
  equipe: { id: "equipe", priceReais: 399, credits: 5500 },
  industria: { id: "industria", priceReais: 999, credits: 16000 },
};

function json(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function refuseCrossSite(req) {
  const site = req.headers["sec-fetch-site"];
  return site && site !== "same-origin" && site !== "none";
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return { raw, json: raw ? JSON.parse(raw) : {} };
}

async function handleApi(req, res, url) {
  if (url.pathname === "/health") {
    return json(res, 200, {
      ok: true,
      service: "infotech-geo-market-api",
      version: "2026-11",
      payment: "mock",
      iaPro: false,
    });
  }
  if (url.pathname === "/v1/pacotes") {
    return json(res, 200, { pacotes: Object.values(PACOTES) });
  }
  if (url.pathname === "/v1/carteira") {
    return json(res, 200, { saldo: db.saldo, lotes: db.lotes, extrato: db.extrato });
  }
  if (url.pathname === "/v1/pagamentos/pix" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const pacote = PACOTES[body.pacoteId];
    if (!pacote) return json(res, 400, { error: "Pacote inválido" });
    const id = crypto.randomUUID();
    const externoId = `mock_${body.idem || id}`;
    const charge = {
      pagamentoId: id,
      externoId,
      qrCode: "data:text/plain,PIX-MOCK",
      copiaECola: `PIX-MOCK-${externoId}`,
      expiraEm: Math.floor(Date.now() / 1000) + 1800,
      valorCentavos: Math.round(pacote.priceReais * 100),
      creditos: pacote.credits,
      provedor: "mock",
      pacote: pacote.id,
      status: "pending",
    };
    db.pagamentos.set(id, charge);
    return json(res, 200, charge);
  }
  if (url.pathname.startsWith("/v1/pagamentos/") && url.pathname.endsWith("/simular-aprovacao") && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const id = url.pathname.split("/")[3];
    const pag = db.pagamentos.get(id);
    if (!pag) return json(res, 404, { error: "Não encontrado" });
    if (pag.status !== "approved") {
      pag.status = "approved";
      db.saldo += pag.creditos;
      db.lotes.push({
        id: crypto.randomUUID(),
        origem: "compra",
        inicial: pag.creditos,
        restante: pag.creditos,
        expira_em: Math.floor(Date.now() / 1000) + 365 * 86400,
      });
      db.extrato.unshift({
        id: crypto.randomUUID(),
        delta: pag.creditos,
        tipo: "credito",
        produto: `pacote_${pag.pacote}`,
        criado_em: Math.floor(Date.now() / 1000),
      });
    }
    return json(res, 200, { ok: true, credited: true, saldo: db.saldo });
  }
  if (url.pathname === "/v1/compras" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const itens = body.itens || [];
    if (!itens.length || itens.length > 200) return json(res, 400, { error: "Lote inválido" });
    if (db.compras.has(body.idem)) {
      const prev = db.compras.get(body.idem);
      return json(res, 200, { ...prev, saldo: db.saldo });
    }
    let total = 0;
    for (const it of itens) total += it.pessoa_natural ? 1 : it.nivel === "completo" ? 3 : it.nivel === "vertical" ? 8 : 1;
    if (db.saldo < total) return json(res, 402, { error: "Saldo insuficiente" });
    db.saldo -= total;
    let left = total;
    for (const lote of db.lotes) {
      if (left <= 0) break;
      const take = Math.min(lote.restante, left);
      lote.restante -= take;
      left -= take;
    }
    const compraId = crypto.randomUUID();
    const chaves = itens.map((it) => ({
      lead_id: it.lead_id,
      nivel: it.nivel,
      key_b64: Buffer.from(`demo-key-${it.lead_id}-${it.nivel}`).toString("base64"),
    }));
    const payload = { compraId, creditos: total, chaves, saldo: db.saldo };
    db.compras.set(body.idem, payload);
    db.extrato.unshift({
      id: crypto.randomUUID(),
      delta: -total,
      tipo: "debito",
      produto: "lead_essencial",
      criado_em: Math.floor(Date.now() / 1000),
    });
    return json(res, 200, payload);
  }
  if (url.pathname.startsWith("/v1/compras/") && req.method === "GET") {
    for (const value of db.compras.values()) {
      if (value.compraId === url.pathname.split("/")[3]) {
        return json(res, 200, { chaves: value.chaves, creditos: value.creditos, qtd: value.chaves.length });
      }
    }
    return json(res, 404, { error: "Compra não encontrada" });
  }
  if (url.pathname === "/v1/ia/mensagens" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const dia = new Date().toISOString().slice(0, 10);
    const usadas = db.ia.get(dia) || 0;
    if (usadas >= 5) {
      return json(res, 429, { error: "Cota grátis esgotada (5/dia). IA Pro desligada.", usadas, limite: 5 });
    }
    db.ia.set(dia, usadas + 1);
    return json(res, 200, {
      resposta: `Consultor grátis: sobre “${String(body.mensagem || "").slice(0, 120)}” — explorar o mapa é grátis; MEI só na contagem agregada.`,
      usadas: usadas + 1,
      limite: 5,
      modelo: "workers-ai-free",
      fontes: ["cubo local"],
    });
  }
  if (url.pathname === "/v1/assinaturas" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const creditos = body.plano === "solo" ? 600 : body.plano === "radar" ? 1500 : 5000;
    db.assinatura = { plano: body.plano, status: "ativa" };
    db.saldo += creditos;
    return json(res, 200, { id: crypto.randomUUID(), plano: body.plano, status: "ativa", creditos });
  }
  if (url.pathname === "/v1/assinaturas/cancelar" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    if (db.assinatura) db.assinatura.status = "cancelada";
    return json(res, 200, { ok: true, status: "cancelada" });
  }
  if (url.pathname === "/v1/optout" && req.method === "POST") {
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: "Rota não encontrada" });
}

function contentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".gz")) return "application/gzip";
  if (filePath.endsWith(".parquet")) return "application/octet-stream";
  if (filePath.endsWith(".bin")) return "application/octet-stream";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function serveFile(res, filePath) {
  if (!existsSync(filePath)) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "content-type": contentType(filePath) });
  createReadStream(filePath).pipe(res);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname === "/health" || url.pathname.startsWith("/v1/")) {
      return await handleApi(req, res, url);
    }
    if (url.pathname.startsWith("/data/")) {
      const rel = decodeURIComponent(url.pathname.slice("/data/".length));
      return serveFile(res, path.join(dataPublic, rel));
    }
    let filePath = path.join(dist, url.pathname === "/" ? "index.html" : url.pathname);
    if (!existsSync(filePath) || url.pathname === "/" || !path.extname(url.pathname)) {
      filePath = path.join(dist, "index.html");
    }
    return serveFile(res, filePath);
  } catch (err) {
    console.error(err);
    json(res, 500, { error: String(err) });
  }
});

if (!existsSync(dist)) {
  console.error("dist/ ausente — rode pnpm --filter @infotech/web build antes");
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`Info Tech BI Geo Market em http://${HOST}:${PORT}`);
});
