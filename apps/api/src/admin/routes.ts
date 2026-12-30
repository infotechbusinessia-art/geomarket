import { Hono } from "hono";
import type { AppDb } from "../db/memory.js";
import {
  clearSessionCookieHeader,
  parseAdminEmails,
  readSessionCookie,
  requestAdminCode,
  resolveAdminSession,
  sessionCookieHeader,
  verifyAdminCode,
} from "./auth.js";
import {
  buildAdminDashboard,
  sanitizeAdminMetrics,
  tableToCsv,
  type MetricsSnapshot,
} from "./metrics.js";
import { createAccountUsageClient } from "../quotas/accountUsage.js";
import { bumpCounter, getCounter, snapshotCotas } from "../quotas/counters.js";

export type AdminEnv = {
  DB?: D1Database;
  PUBLIC_BUCKET?: R2Bucket;
  PUBLIC_DATA_BASE_URL?: string;
  DATA_VERSION?: string;
  ADMIN_EMAILS?: string;
  /** Código de teste gerado no deploy (secret). Nunca logar. */
  ADMIN_BOOTSTRAP_CODE?: string;
  CF_ACCOUNT_ID?: string;
  /** Nunca logar. Só em runtime via secret/env do comando. */
  CF_API_TOKEN?: string;
  /** Testes: neurons da conta mockados */
  MOCK_ACCOUNT_AI_NEURONS?: string;
  ENVIRONMENT?: string;
};

type AdminVars = {
  db: AppDb;
  adminEmail: string;
};

export function createAdminApp(opts: {
  getDb: (env: AdminEnv) => AppDb;
  loadCarga: (env: AdminEnv) => Promise<MetricsSnapshot | null>;
  usageClient?: ReturnType<typeof createAccountUsageClient>;
  defaultEnv?: AdminEnv;
}) {
  const app = new Hono<{ Bindings: AdminEnv; Variables: AdminVars }>();
  const usage = opts.usageClient ?? createAccountUsageClient();
  const baseEnv = () => opts.defaultEnv ?? {};
  const envOf = (c: { env: AdminEnv }) => ({ ...baseEnv(), ...(c.env ?? {}) });

  app.use("*", async (c, next) => {
    c.set("db", opts.getDb(envOf(c)));
    await next();
  });

  app.post("/api/admin/auth/request-code", async (c) => {
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      return c.json({ error: "Cross-site bloqueado" }, 403);
    }
    const body = await c.req.json<{ email: string }>();
    const e = envOf(c);
    const allow = parseAdminEmails(e.ADMIN_EMAILS);
    const hasBootstrap = Boolean(e.ADMIN_BOOTSTRAP_CODE);
    const result = await requestAdminCode(c.get("db"), body.email ?? "", allow, {
      bootstrapCode: e.ADMIN_BOOTSTRAP_CODE,
      returnCodigoDev: (e.ENVIRONMENT ?? "development") !== "production",
    });
    if (!result.ok) return c.json({ error: result.error }, result.status as 403);
    const payload: Record<string, unknown> = {
      ok: true,
      message: hasBootstrap
        ? "Modo bootstrap: use o código impresso no deploy (secret ADMIN_BOOTSTRAP_CODE)"
        : "Se autorizado, código gerado",
      modo: hasBootstrap ? "bootstrap" : result.modo ?? "email",
    };
    if ((e.ENVIRONMENT ?? "development") !== "production" && result.codigoDev) {
      payload.codigoDev = result.codigoDev;
    }
    return c.json(payload);
  });

  app.post("/api/admin/auth/verify", async (c) => {
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      return c.json({ error: "Cross-site bloqueado" }, 403);
    }
    const body = await c.req.json<{ email: string; codigo: string }>();
    const e = envOf(c);
    const allow = parseAdminEmails(e.ADMIN_EMAILS);
    const result = await verifyAdminCode(c.get("db"), body.email ?? "", body.codigo ?? "", allow, {
      bootstrapCode: e.ADMIN_BOOTSTRAP_CODE,
    });
    if (!result.ok) return c.json({ error: result.error }, result.status as 401);
    const secure = (envOf(c).ENVIRONMENT ?? "") === "production";
    c.header("Set-Cookie", sessionCookieHeader(result.token, secure));
    return c.json({ ok: true, email: body.email.trim().toLowerCase() });
  });

  app.post("/api/admin/auth/logout", async (c) => {
    const secure = (envOf(c).ENVIRONMENT ?? "") === "production";
    c.header("Set-Cookie", clearSessionCookieHeader(secure));
    return c.json({ ok: true });
  });

  // Middleware de sessão para o restante de /api/admin/*
  app.use("/api/admin/*", async (c, next) => {
    if (c.req.path.startsWith("/api/admin/auth/")) return next();
    const token =
      readSessionCookie(c.req.header("cookie")) ||
      c.req.header("x-admin-token") ||
      undefined;
    const session = await resolveAdminSession(c.get("db"), token);
    if (!session) return c.json({ error: "Não autorizado" }, 401);
    const allow = parseAdminEmails(envOf(c).ADMIN_EMAILS);
    if (!allow.has(session.email)) return c.json({ error: "E-mail não autorizado" }, 403);
    c.set("adminEmail", session.email);
    await next();
  });

  app.get("/api/admin/me", (c) => c.json({ email: c.get("adminEmail") }));

  app.get("/api/admin/dashboard", async (c) => {
    const uf = c.req.query("uf");
    const cnae = c.req.query("cnae");
    const periodo = c.req.query("periodo") ?? "carga";
    const e = envOf(c);
    const carga = await opts.loadCarga(e);
    let mockNeurons: number | null | undefined;
    if (e.MOCK_ACCOUNT_AI_NEURONS === "unavailable") mockNeurons = null;
    else if (e.MOCK_ACCOUNT_AI_NEURONS != null && e.MOCK_ACCOUNT_AI_NEURONS !== "") {
      mockNeurons = Number(e.MOCK_ACCOUNT_AI_NEURONS);
    } else if ((e.ENVIRONMENT ?? "development") !== "production") {
      // local: uso da conta conhecido baixo para o painel não ficar sempre fail-closed
      mockNeurons = 100;
    }

    const accountAi = await usage.getAccountAiUsage({
      accountId: e.CF_ACCOUNT_ID,
      apiToken: e.CF_API_TOKEN,
      mockNeurons,
    });

    const dash = await buildAdminDashboard({
      db: c.get("db"),
      carga,
      accountAi,
    });

    // filtros leves (não inventam dados — só recortam séries/agregados existentes)
    if (uf || cnae) {
      dash.filtros = { uf: uf ?? null, cnae: cnae ?? null, periodo };
    }

    // LGPD: garantir sanitize final
    return c.json(sanitizeAdminMetrics(dash));
  });

  app.get("/api/admin/cotas", async (c) => {
    const snap = await snapshotCotas(c.get("db"));
    return c.json(snap);
  });

  app.get("/api/admin/export.csv", async (c) => {
    const table = c.req.query("table") ?? "base_uf";
    const carga = await opts.loadCarga(envOf(c));
    const dash = sanitizeAdminMetrics(
      await buildAdminDashboard({
        db: c.get("db"),
        carga,
        accountAi: { ok: true, neuronsUsed: 0, fetchedAt: Date.now(), source: "mock" },
      }),
    );

    let rows: Array<Record<string, unknown>> = [];
    let columns: string[] = [];
    if (table === "base_uf") {
      const por = ((dash.base as Record<string, unknown>)?.por_uf ?? {}) as Record<string, number>;
      rows = Object.entries(por).map(([uf, n]) => ({ uf, ativos: n }));
      columns = ["uf", "ativos"];
    } else if (table === "base_cnae") {
      const por = ((dash.base as Record<string, unknown>)?.por_cnae2 ?? {}) as Record<string, number>;
      rows = Object.entries(por).map(([cnae2, n]) => ({ cnae2, ativos: n }));
      columns = ["cnae2", "ativos"];
    } else if (table === "cobertura") {
      const campos = ((dash.cobertura as Record<string, unknown>)?.campos ?? {}) as Record<
        string,
        { count: number; pct: number; status?: string }
      >;
      rows = Object.entries(campos).map(([campo, v]) => ({
        campo,
        count: v.count,
        pct: v.pct,
        status: v.status ?? "",
      }));
      columns = ["campo", "count", "pct", "status"];
    } else if (table === "cotas") {
      const recursos = ((dash.saude as Record<string, unknown>)?.cotas_free ?? {}) as Record<
        string,
        { usado: number; cap: number; frac: number }
      >;
      rows = Object.entries(recursos).map(([recurso, v]) => ({
        recurso,
        usado: v.usado,
        cap: v.cap,
        frac: v.frac,
      }));
      columns = ["recurso", "usado", "cap", "frac"];
    } else {
      return c.json({ error: "table inválida" }, 400);
    }

    const csv = tableToCsv(rows, columns);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="geomarket-admin-${table}.csv"`,
        "cache-control": "no-store",
      },
    });
  });

  /** Endpoint interno de teste: incrementa contador (não exposto no front). */
  app.post("/api/admin/debug/bump-cota", async (c) => {
    if ((envOf(c).ENVIRONMENT ?? "development") === "production") {
      return c.json({ error: "indisponível" }, 404);
    }
    const body = await c.req.json<{ recurso: string; delta?: number }>();
    const n = await bumpCounter(c.get("db"), body.recurso, body.delta ?? 1);
    return c.json({ recurso: body.recurso, usado: n, atual: await getCounter(c.get("db"), body.recurso) });
  });

  return app;
}
