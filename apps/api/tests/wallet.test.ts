import { beforeEach, describe, expect, it } from "vitest";
import { createApp, memorySingleton } from "../src/index.js";
import { MockPaymentProvider } from "../src/payments/mock.js";

describe("carteira e pix mock", () => {
  beforeEach(() => {
    for (const key of Object.keys(memorySingleton.tables)) {
      memorySingleton.tables[key] = [];
    }
  });

  it("credita bônus na conta demo e saldo inicia em 25", async () => {
    const app = createApp({ MOCK_WEBHOOK_SECRET: "test-secret" });
    const res = await app.request("http://localhost/v1/carteira");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.saldo).toBe(25);
  });

  it("webhook repetido não credita duas vezes", async () => {
    const secret = "test-secret";
    const app = createApp({ MOCK_WEBHOOK_SECRET: secret, PAYMENT_PROVIDER: "mock" });
    const pix = await app.request("http://localhost/v1/pagamentos/pix", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ pacoteId: "inicial", idem: "idem-1" }),
    });
    const charge = await pix.json();

    const provider = new MockPaymentProvider(secret);
    const payload = JSON.stringify({
      externo_id: charge.externoId,
      status: "approved",
    });
    const sig = await provider.sign(payload);

    const first = await app.request("http://localhost/v1/webhooks/mock", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mock-signature": sig },
      body: payload,
    });
    const second = await app.request("http://localhost/v1/webhooks/mock", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mock-signature": sig },
      body: payload,
    });
    const a = await first.json();
    const b = await second.json();
    expect(a.credited).toBe(true);
    expect(b.duplicated).toBe(true);

    const carteira = await (await app.request("http://localhost/v1/carteira")).json();
    expect(carteira.saldo).toBe(25 + 500);
  });

  it("compra debita e devolve chaves; saldo nunca negativo", async () => {
    const app = createApp({ DATA_VERSION: "2026-11" });
    await app.request("http://localhost/v1/carteira");
    const compra = await app.request("http://localhost/v1/compras", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({
        idem: "compra-1",
        itens: [
          { lead_id: 1, nivel: "essencial" },
          { lead_id: 2, nivel: "essencial", pessoa_natural: true },
        ],
      }),
    });
    expect(compra.status).toBe(200);
    const body = await compra.json();
    expect(body.creditos).toBe(2);
    expect(body.chaves).toHaveLength(2);
    expect(body.saldo).toBe(23);

    const again = await app.request("http://localhost/v1/compras", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({
        idem: "compra-1",
        itens: [{ lead_id: 1, nivel: "essencial" }],
      }),
    });
    const againBody = await again.json();
    expect(againBody.saldo).toBe(23);
  });

  it("assinatura cancela em uma chamada", async () => {
    const app = createApp();
    await app.request("http://localhost/v1/assinaturas", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ plano: "solo" }),
    });
    const cancel = await app.request("http://localhost/v1/assinaturas/cancelar", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(cancel.status).toBe(200);
    expect((await cancel.json()).status).toBe("cancelada");
  });
});
