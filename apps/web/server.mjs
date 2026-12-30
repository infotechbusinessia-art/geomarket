/**
 * Servidor único (front estático + API em memória) para preview / publish-app.
 * Em Cloudflare, use apps/api via Wrangler — ver docs/DEPLOY.md.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(__dirname, "dist");
const dataPublic = path.resolve(__dirname, "../../data/public");
const PORT = Number(process.env.PORT || 4317);
const HOST = process.env.HOST || "0.0.0.0";
const ADMIN_EMAILS = new Set(
  String(process.env.ADMIN_EMAILS || "infotech.business.ia@gmail.com,dono@infotechbi.local")
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@")),
);
const ADMIN_BOOTSTRAP_CODE = process.env.ADMIN_BOOTSTRAP_CODE || "";

const FREE_DAILY = {
  ai_neurons: 10_000,
  workers_requests: 100_000,
  kv_reads: 100_000,
  kv_writes: 1_000,
  d1_reads: 5_000_000,
  d1_writes: 100_000,
  r2_ops: 1_000,
};
const GEOMARKET_AI_FRAC = 0.15;
const ACCOUNT_AI_SOFT = 0.7;
const SERVICE_FRAC = 0.2;

// --- mini banco / carteira / admin ---
const db = {
  saldo: 25,
  lotes: [{ id: "bonus", origem: "bonus", inicial: 25, restante: 25, expira_em: Math.floor(Date.now() / 1000) + 30 * 86400 }],
  extrato: [{ id: "1", delta: 25, tipo: "credito", produto: "bonus", criado_em: Math.floor(Date.now() / 1000) }],
  pagamentos: new Map(),
  compras: new Map(),
  ia: new Map(),
  assinatura: null,
  adminCodes: new Map(),
  adminSessions: new Map(),
  cotas: new Map(),
  buscas: [],
  usuarios: 1,
};

const PACOTES = {
  inicial: { id: "inicial", priceReais: 49, credits: 500 },
  profissional: { id: "profissional", priceReais: 149, credits: 1800 },
  equipe: { id: "equipe", priceReais: 399, credits: 5500 },
  industria: { id: "industria", priceReais: 999, credits: 16000 },
};

function json(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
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

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function bumpCota(recurso, delta = 1) {
  const key = `${today()}:${recurso}`;
  const n = (db.cotas.get(key) || 0) + delta;
  db.cotas.set(key, n);
  return n;
}

function getCota(recurso) {
  return db.cotas.get(`${today()}:${recurso}`) || 0;
}

function capOf(recurso) {
  const free = FREE_DAILY[recurso] || 0;
  const frac = recurso === "ai_neurons" ? GEOMARKET_AI_FRAC : SERVICE_FRAC;
  return Math.floor(free * frac);
}

function snapshotCotas() {
  const recursos = {};
  for (const recurso of Object.keys(FREE_DAILY)) {
    const usado = getCota(recurso);
    const cap = capOf(recurso);
    const frac = recurso === "ai_neurons" ? GEOMARKET_AI_FRAC : SERVICE_FRAC;
    recursos[recurso] = {
      usado,
      cap,
      frac,
      free_daily: FREE_DAILY[recurso],
      pct_cap: cap ? Math.round((1000 * usado) / cap) / 10 : 0,
    };
  }
  return { dia: today(), recursos, account_ai_soft_limit: ACCOUNT_AI_SOFT };
}

function decideAiGate(geoUsed, accountUsed, usageOk) {
  const accountCap = FREE_DAILY.ai_neurons;
  const geoCap = Math.floor(accountCap * GEOMARKET_AI_FRAC);
  if (!usageOk || accountUsed == null) {
    return {
      allowed: false,
      reason: "usage_unavailable",
      message: "Uso de Workers AI da conta indisponível — fail-closed",
      geomarketUsed: geoUsed,
      geomarketCap: geoCap,
      accountUsed: null,
      accountCap,
    };
  }
  if (accountUsed >= accountCap * ACCOUNT_AI_SOFT) {
    return {
      allowed: false,
      reason: "account_soft_limit",
      message: "Conta acima de 70% da cota diária de neurons — IA desligada",
      geomarketUsed: geoUsed,
      geomarketCap: geoCap,
      accountUsed,
      accountCap,
    };
  }
  if (geoUsed >= geoCap) {
    return {
      allowed: false,
      reason: "geomarket_cap",
      message: "Teto Geo Market 15% atingido",
      geomarketUsed: geoUsed,
      geomarketCap: geoCap,
      accountUsed,
      accountCap,
    };
  }
  return { allowed: true, geomarketUsed: geoUsed, geomarketCap: geoCap, accountUsed, accountCap };
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function sessionCookie(token) {
  return `gm_admin=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${12 * 3600}`;
}

async function loadMetrics() {
  const candidates = [
    path.join(dataPublic, "metrics-current.json"),
    path.join(dataPublic, "v/2026-11-real/metrics.json"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return JSON.parse(await readFile(p, "utf8"));
  }
  return null;
}

function sanitize(m) {
  if (!m) return {};
  const clone = JSON.parse(JSON.stringify(m));
  delete clone.leads;
  delete clone.pessoa_natural_lista;
  delete clone.mei_lista;
  delete clone.emails;
  delete clone.telefones;
  return clone;
}

function requireAdmin(req, res) {
  const token = readCookie(req, "gm_admin") || req.headers["x-admin-token"];
  if (!token) {
    json(res, 401, { error: "Não autorizado" });
    return null;
  }
  const session = db.adminSessions.get(sha256(token));
  if (!session || session.expira_em < Math.floor(Date.now() / 1000)) {
    json(res, 401, { error: "Não autorizado" });
    return null;
  }
  if (!ADMIN_EMAILS.has(session.email)) {
    json(res, 403, { error: "E-mail não autorizado" });
    return null;
  }
  return session;
}

function tableToCsv(rows, columns) {
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => columns.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

async function handleAdmin(req, res, url) {
  bumpCota("workers_requests", 1);

  if (url.pathname === "/api/admin/auth/request-code" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    if (!ADMIN_EMAILS.has(email)) return json(res, 403, { error: "E-mail não autorizado" });
    if (ADMIN_BOOTSTRAP_CODE) {
      return json(res, 200, {
        ok: true,
        modo: "bootstrap",
        message: "Modo bootstrap: use o código do deploy (ADMIN_BOOTSTRAP_CODE)",
      });
    }
    const codigo = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
    db.adminCodes.set(email, {
      hash: sha256(codigo),
      expira_em: Math.floor(Date.now() / 1000) + 600,
      tentativas: 0,
    });
    return json(res, 200, { ok: true, codigoDev: codigo, modo: "email" });
  }

  if (url.pathname === "/api/admin/auth/verify" && req.method === "POST") {
    if (refuseCrossSite(req)) return json(res, 403, { error: "Cross-site bloqueado" });
    const { json: body } = await readBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    const codigo = String(body.codigo || "").trim();
    if (!ADMIN_EMAILS.has(email)) return json(res, 403, { error: "E-mail não autorizado" });
    if (ADMIN_BOOTSTRAP_CODE && codigo === ADMIN_BOOTSTRAP_CODE) {
      const token = randomBytes(32).toString("hex");
      db.adminSessions.set(sha256(token), {
        email,
        expira_em: Math.floor(Date.now() / 1000) + 12 * 3600,
      });
      return json(res, 200, { ok: true, email }, { "set-cookie": sessionCookie(token) });
    }
    const row = db.adminCodes.get(email);
    if (!row) return json(res, 400, { error: "Código não solicitado (ou use o bootstrap do deploy)" });
    if (row.expira_em < Math.floor(Date.now() / 1000)) return json(res, 401, { error: "Código expirado" });
    if (row.tentativas >= 5) return json(res, 429, { error: "Muitas tentativas" });
    if (sha256(codigo) !== row.hash) {
      row.tentativas += 1;
      return json(res, 401, { error: "Código inválido" });
    }
    const token = randomBytes(32).toString("hex");
    db.adminSessions.set(sha256(token), {
      email,
      expira_em: Math.floor(Date.now() / 1000) + 12 * 3600,
    });
    return json(res, 200, { ok: true, email }, { "set-cookie": sessionCookie(token) });
  }

  if (url.pathname === "/api/admin/auth/logout" && req.method === "POST") {
    return json(res, 200, { ok: true }, { "set-cookie": "gm_admin=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict" });
  }

  const session = requireAdmin(req, res);
  if (!session) return;

  if (url.pathname === "/api/admin/me") return json(res, 200, { email: session.email });

  if (url.pathname === "/api/admin/dashboard") {
    const carga = sanitize(await loadMetrics());
    const cotas = snapshotCotas();
    // local: uso da conta mockado baixo (analytics só com token em prod)
    const accountNeurons = 100;
    const accountOk = true;
    const dash = {
      ...carga,
      gerado_em_painel: new Date().toISOString(),
      fonte_carga: carga?.base ? "metrics.json" : "ausente",
      filtros: {
        uf: url.searchParams.get("uf"),
        cnae: url.searchParams.get("cnae"),
        periodo: url.searchParams.get("periodo") || "carga",
      },
      negocio: {
        ...(carga.negocio || {}),
        usuarios: db.usuarios,
        pix_aprovados: [...db.pagamentos.values()].filter((p) => p.status === "approved").length,
        creditos_vendidos_pix_simulado: [...db.pagamentos.values()]
          .filter((p) => p.status === "approved")
          .reduce((a, p) => a + (p.creditos || 0), 0),
        leads_entregues: [...db.compras.values()].reduce((a, c) => a + (c.chaves?.length || 0), 0),
        ia_perguntas_hoje: db.ia.get(today()) || 0,
        ia_limite_dia: 5,
        buscas_mais_feitas: [],
        buscas_sem_resultado: [],
      },
      saude: {
        ...(carga.saude || {}),
        workers_ai: {
          ...((carga.saude && carga.saude.workers_ai) || {}),
          neurons_usados_hoje_geomarket: cotas.recursos.ai_neurons.usado,
          teto_geomarket: cotas.recursos.ai_neurons.cap,
          fracao_geomarket: GEOMARKET_AI_FRAC,
          account_neurons_hoje: accountNeurons,
          account_soft_limit: ACCOUNT_AI_SOFT,
          account_usage_ok: accountOk,
          account_usage_source: "mock",
          corte_fail_closed: !accountOk,
        },
        cotas_free: cotas.recursos,
        travas: {
          ai_geomarket_pct: 15,
          ai_account_soft_pct: 70,
          ai_fail_closed: true,
          servicos_pct: 20,
          prefixo: "geomarket-",
        },
      },
    };
    return json(res, 200, sanitize(dash));
  }

  if (url.pathname === "/api/admin/cotas") return json(res, 200, snapshotCotas());

  if (url.pathname === "/api/admin/export.csv") {
    const table = url.searchParams.get("table") || "cobertura";
    const carga = sanitize(await loadMetrics());
    let rows = [];
    let columns = [];
    if (table === "cobertura") {
      const campos = (carga.cobertura && carga.cobertura.campos) || {};
      rows = Object.entries(campos).map(([campo, v]) => ({
        campo,
        count: v.count,
        pct: v.pct,
        status: v.status || "",
      }));
      columns = ["campo", "count", "pct", "status"];
    } else if (table === "cotas") {
      const snap = snapshotCotas().recursos;
      rows = Object.entries(snap).map(([recurso, v]) => ({
        recurso,
        usado: v.usado,
        cap: v.cap,
        frac: v.frac,
      }));
      columns = ["recurso", "usado", "cap", "frac"];
    } else if (table === "base_uf") {
      const por = (carga.base && carga.base.por_uf) || {};
      rows = Object.entries(por).map(([uf, ativos]) => ({ uf, ativos }));
      columns = ["uf", "ativos"];
    } else if (table === "base_cnae") {
      const por = (carga.base && carga.base.por_cnae2) || {};
      rows = Object.entries(por).map(([cnae2, ativos]) => ({ cnae2, ativos }));
      columns = ["cnae2", "ativos"];
    } else {
      return json(res, 400, { error: "table inválida" });
    }
    const csv = tableToCsv(rows, columns);
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="geomarket-admin-${table}.csv"`,
      "cache-control": "no-store",
    });
    return res.end(csv);
  }

  return json(res, 404, { error: "Rota admin não encontrada" });
}

async function handleApi(req, res, url) {
  bumpCota("workers_requests", 1);

  if (url.pathname === "/health") {
    return json(res, 200, {
      ok: true,
      service: "geomarket-api",
      version: "2026-11-real",
      payment: "mock",
      iaPro: false,
      prefix: "geomarket-",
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
    if (getCota("d1_writes") >= capOf("d1_writes")) {
      return json(res, 429, { error: "Cota D1 writes Geo Market esgotada", modo: "somente_leitura" });
    }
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
    bumpCota("d1_writes", 1);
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
    if (getCota("d1_writes") >= capOf("d1_writes")) {
      return json(res, 429, { error: "Cota D1 writes Geo Market esgotada", modo: "somente_leitura" });
    }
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
    bumpCota("d1_writes", 1);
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
    const accountNeurons = Number(process.env.MOCK_ACCOUNT_AI_NEURONS ?? "100");
    const usageOk = process.env.MOCK_ACCOUNT_AI_NEURONS !== "unavailable";
    const gate = decideAiGate(getCota("ai_neurons"), usageOk ? accountNeurons : null, usageOk);
    if (!gate.allowed) return json(res, 429, { error: gate.message, reason: gate.reason, ...gate });
    const { json: body } = await readBody(req);
    const dia = today();
    const usadas = db.ia.get(dia) || 0;
    if (usadas >= 5) {
      return json(res, 429, { error: "Cota grátis esgotada (5/dia). IA Pro desligada.", usadas, limite: 5 });
    }
    db.ia.set(dia, usadas + 1);
    bumpCota("ai_neurons", 50);
    return json(res, 200, {
      resposta: `Consultor grátis: sobre “${String(body.mensagem || "").slice(0, 120)}” — explorar o mapa é grátis; MEI só na contagem agregada.`,
      usadas: usadas + 1,
      limite: 5,
      modelo: "workers-ai-free",
      fontes: ["cubo local"],
      cotas: { geomarketUsed: gate.geomarketUsed + 50, geomarketCap: gate.geomarketCap, accountUsed: gate.accountUsed },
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
  if (filePath.endsWith(".csv")) return "text/csv; charset=utf-8";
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
    if (url.pathname.startsWith("/api/admin")) {
      return await handleAdmin(req, res, url);
    }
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
