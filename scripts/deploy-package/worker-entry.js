/**
 * Worker geomarket-api (pacote de teste) — Hono API + assets estáticos.
 * Sem routes custom / DNS / Pages. Somente *.workers.dev.
 */
import { createApp, setMetricsFixture } from "./app.mjs";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Rate limit simples em endpoints públicos (KV contador / minuto)
    if (url.pathname.startsWith("/v1/") || url.pathname === "/health") {
      const limited = await rateLimitPublic(env, request);
      if (limited) return limited;
    }

    // API
    if (
      url.pathname === "/health" ||
      url.pathname.startsWith("/v1/") ||
      url.pathname.startsWith("/api/admin")
    ) {
      if (env.METRICS_JSON) {
        try {
          setMetricsFixture(JSON.parse(env.METRICS_JSON));
        } catch (_) {}
      } else if (env.ASSETS) {
        try {
          const mr = await env.ASSETS.fetch(
            new Request(new URL("/data/metrics-current.json", url.origin)),
          );
          if (mr.ok) setMetricsFixture(await mr.json());
        } catch (_) {}
      }
      const app = createApp(env);
      return app.fetch(request, env, ctx);
    }

    // Busca leve em D1 (mapa/SEO)
    if (url.pathname === "/api/busca" && request.method === "GET") {
      return handleBusca(request, env);
    }

    // Assets (SPA + /data)
    if (env.ASSETS) {
      let res = await env.ASSETS.fetch(request);
      if (res.status === 404 && !url.pathname.includes(".")) {
        const idx = new URL("/index.html", url.origin);
        res = await env.ASSETS.fetch(new Request(idx, request));
      }
      return res;
    }
    return new Response("assets ausentes", { status: 500 });
  },
};

async function rateLimitPublic(env, request) {
  if (!env.KV) return null;
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const minute = Math.floor(Date.now() / 60000);
  const key = `rl:${ip}:${minute}`;
  const n = Number((await env.KV.get(key)) || 0);
  const cap = Number(env.PUBLIC_RATE_LIMIT_PER_MIN || 60);
  if (n >= cap) {
    return new Response(JSON.stringify({ error: "rate limit" }), {
      status: 429,
      headers: { "content-type": "application/json" },
    });
  }
  await env.KV.put(key, String(n + 1), { expirationTtl: 120 });
  return null;
}

async function handleBusca(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const uf = url.searchParams.get("uf") || "SP";
  const cnae = url.searchParams.get("cnae") || "";
  if (!env.DB) return Response.json({ results: [], error: "sem D1" }, { status: 503 });
  let sql = "SELECT lead_id, cnpj_mascara, nome_mascara, uf, bairro, cnae, score, lat3, lon3, pessoa_natural, niveis FROM lead_vitrine WHERE uf = ?";
  const binds = [uf];
  if (cnae) {
    sql += " AND cnae LIKE ?";
    binds.push(cnae + "%");
  }
  if (q) {
    sql += " AND (lower(bairro) LIKE ? OR lower(cnpj_mascara) LIKE ? OR cnae LIKE ?)";
    const like = `%${q}%`;
    binds.push(like, like, like);
  }
  sql += " ORDER BY score DESC LIMIT 50";
  const stmt = env.DB.prepare(sql);
  const rows = await stmt.bind(...binds).all();
  // registra busca (sem PII)
  try {
    await env.DB.prepare(
      "INSERT INTO busca_evento (id, dia, query_norm, uf, cnae2, resultados, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        new Date().toISOString().slice(0, 10),
        q || "*",
        uf,
        cnae.slice(0, 2) || null,
        (rows.results || []).length,
        Math.floor(Date.now() / 1000),
      )
      .run();
  } catch (_) {}
  return Response.json({ results: rows.results || [], q, uf, cnae });
}
