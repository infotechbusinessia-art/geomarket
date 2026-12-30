import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp, memorySingleton, setMetricsFixture } from "../src/index.js";
import { parseNeuronsFromAnalytics } from "../src/quotas/accountUsage.js";

const metricsPath = [
  resolve(process.cwd(), "../../data/public/v/2026-11-real/metrics.json"),
  resolve(process.cwd(), "../../fixtures/admin/metrics-2026-11-real.json"),
].find((p) => {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
})!;

describe("admin + cotas", () => {
  beforeEach(() => {
    for (const key of Object.keys(memorySingleton.tables)) {
      memorySingleton.tables[key] = [];
    }
    const raw = JSON.parse(readFileSync(metricsPath, "utf8"));
    setMetricsFixture(raw);
  });

  const env = {
    ADMIN_EMAILS: "dono@infotechbi.local,infotech.business.ia@gmail.com",
    ENVIRONMENT: "development",
    MOCK_ACCOUNT_AI_NEURONS: "100",
    DATA_VERSION: "2026-11-real",
    MOCK_WEBHOOK_SECRET: "test",
  };

  it("bloqueia dashboard sem sessão", async () => {
    const app = createApp(env);
    const res = await app.request("http://localhost/api/admin/dashboard");
    expect(res.status).toBe(401);
  });

  it("login por código e dashboard com números reais da amostra SP", async () => {
    const app = createApp(env);
    const reqCode = await app.request("http://localhost/api/admin/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "dono@infotechbi.local" }),
    });
    expect(reqCode.status).toBe(200);
    const { codigoDev } = await reqCode.json();
    expect(codigoDev).toMatch(/^\d{6}$/);

    const verify = await app.request("http://localhost/api/admin/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "dono@infotechbi.local", codigo: codigoDev }),
    });
    expect(verify.status).toBe(200);
    const cookie = verify.headers.get("set-cookie") || "";
    expect(cookie).toContain("gm_admin=");

    const dash = await app.request("http://localhost/api/admin/dashboard", {
      headers: { cookie: cookie.split(";")[0]! },
    });
    expect(dash.status).toBe(200);
    const body = await dash.json();
    expect(body.base.ativos_processados).toBe(2765);
    expect(body.base.vendaveis).toBe(2661);
    expect(body.base.mei_excluidos).toBe(104);
    expect(body.base.food_service_cnae56.vendaveis).toBe(411);
    expect(body.cobertura.leads_vitrine).toBe(2661);
    expect(body.saude.travas.prefixo).toBe("geomarket-");
    expect(body.saude.travas.ai_fail_closed).toBe(false);
    expect(body.saude.travas.ai_account_soft_requires_analytics).toBe(true);
    expect(body.saude.travas.servicos_pct).toBe(20);
    expect(body.leads).toBeUndefined();
    expect(body.mei_lista).toBeUndefined();
  });

  it("rejeita e-mail fora da allowlist", async () => {
    const app = createApp(env);
    const res = await app.request("http://localhost/api/admin/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "outro@example.com" }),
    });
    expect(res.status).toBe(403);
  });

  it("IA funciona sem analytics da conta (cap 15% próprio)", async () => {
    const app = createApp({ ...env, MOCK_ACCOUNT_AI_NEURONS: "unavailable" });
    const res = await app.request("http://localhost/v1/ia/mensagens", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ mensagem: "teste" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.resposta).toBeTruthy();
    expect(body.cotas.geomarketCap).toBe(1500);
  });

  it("Pix mock simular-aprovacao sem self-fetch", async () => {
    const app = createApp(env);
    const pix = await app.request("http://localhost/v1/pagamentos/pix", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ pacoteId: "inicial", idem: "pix-internal-1" }),
    });
    expect(pix.status).toBe(200);
    const charge = await pix.json();
    const sim = await app.request(`http://localhost/v1/pagamentos/${charge.pagamentoId}/simular-aprovacao`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(sim.status).toBe(200);
    const body = await sim.json();
    expect(body.ok).toBe(true);
    expect(body.credited).toBe(true);
  });

  it("IA desliga com conta em 70%+", async () => {
    const app = createApp({ ...env, MOCK_ACCOUNT_AI_NEURONS: "7000" });
    const res = await app.request("http://localhost/v1/ia/mensagens", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ mensagem: "teste" }),
    });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.reason).toBe("account_soft_limit");
  });

  it("aceita ADMIN_BOOTSTRAP_CODE sem e-mail", async () => {
    const app = createApp({
      ...env,
      ADMIN_EMAILS: "infotech.business.ia@gmail.com",
      ADMIN_BOOTSTRAP_CODE: "654321",
      ENVIRONMENT: "production",
    });
    const verify = await app.request("http://localhost/api/admin/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "infotech.business.ia@gmail.com", codigo: "654321" }),
    });
    expect(verify.status).toBe(200);
    const cookie = (verify.headers.get("set-cookie") || "").split(";")[0]!;
    const me = await app.request("http://localhost/api/admin/me", { headers: { cookie } });
    expect(me.status).toBe(200);
  });

  it("parse neurons do payload analytics", () => {
    expect(
      parseNeuronsFromAnalytics({
        data: {
          viewer: {
            accounts: [{ workersAiAdaptiveGroups: [{ sum: { neurons: 42 } }] }],
          },
        },
      }),
    ).toBe(42);
  });

  it("export CSV cobertura autenticado", async () => {
    const app = createApp(env);
    const reqCode = await app.request("http://localhost/api/admin/auth/request-code", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "dono@infotechbi.local" }),
    });
    const { codigoDev } = await reqCode.json();
    const verify = await app.request("http://localhost/api/admin/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email: "dono@infotechbi.local", codigo: codigoDev }),
    });
    const cookie = (verify.headers.get("set-cookie") || "").split(";")[0]!;
    const csv = await app.request("http://localhost/api/admin/export.csv?table=cobertura", {
      headers: { cookie },
    });
    expect(csv.status).toBe(200);
    const text = await csv.text();
    expect(text).toContain("campo,count,pct,status");
    expect(text).toContain("coordenada");
  });
});
