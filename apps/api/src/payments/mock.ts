import type {
  Charge,
  CreateChargeInput,
  NfseProvider,
  PaymentProvider,
  WebhookEvent,
} from "./types.js";

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

/**
 * Adaptador mock/sandbox completo: cobrança Pix, webhook assinado, idempotência no caller.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = "mock";

  constructor(private readonly webhookSecret: string) {}

  async createPixCharge(input: CreateChargeInput): Promise<Charge> {
    const externoId = `mock_${input.idempotencyKey}`;
    const copia = `00020126580014BR.GOV.BCB.PIX0136${externoId}520400005303986540${(
      input.valorCentavos / 100
    )
      .toFixed(2)
      .padStart(4, "0")}5802BR5925INFO TECH BI GEO MARKET6009SAO PAULO62070503***6304ABCD`;
    return {
      id: crypto.randomUUID(),
      externoId,
      status: "pending",
      qrCode: `data:text/plain,${encodeURIComponent(copia)}`,
      copiaECola: copia,
      expiraEm: Math.floor(Date.now() / 1000) + 30 * 60,
      valorCentavos: input.valorCentavos,
      pacoteId: input.pacoteId,
      contaId: input.contaId,
    };
  }

  async verifyWebhook(headers: Headers, body: string): Promise<WebhookEvent> {
    const sig = headers.get("x-mock-signature") ?? "";
    const expected = await this.sign(body);
    if (!timingSafeEqual(sig, expected)) {
      throw new Error("Assinatura de webhook inválida");
    }
    const payload = JSON.parse(body) as {
      externo_id: string;
      status: "pending" | "approved" | "rejected" | "expired";
    };
    return {
      externoId: payload.externo_id,
      status: payload.status,
      raw: payload,
    };
  }

  async sign(body: string): Promise<string> {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(this.webhookSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body),
    );
    return [...new Uint8Array(mac)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
}

export class MockNfseProvider implements NfseProvider {
  readonly name = "mock-nfse";

  async emitir(input: {
    pagamentoId: string;
    valorCentavos: number;
    tomadorCnpj: string;
    descricao: string;
  }): Promise<{ numero: string; status: "mock" | "emitida" }> {
    return {
      numero: `NFSE-MOCK-${input.pagamentoId.slice(0, 8).toUpperCase()}`,
      status: "mock",
    };
  }
}

/** Stub do adaptador real — ativar com PAYMENT_PROVIDER=mercadopago e secrets. */
export class MercadoPagoStubProvider implements PaymentProvider {
  readonly name = "mercadopago";

  async createPixCharge(): Promise<Charge> {
    throw new Error(
      "Mercado Pago não configurado. Use PAYMENT_PROVIDER=mock ou configure ACCESS_TOKEN.",
    );
  }

  async verifyWebhook(): Promise<WebhookEvent> {
    throw new Error("Mercado Pago não configurado");
  }
}
