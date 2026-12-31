export type PaymentStatus = "pending" | "approved" | "rejected" | "expired";

export interface CreateChargeInput {
  contaId: string;
  pacoteId: string;
  valorCentavos: number;
  creditos: number;
  idempotencyKey: string;
}

export interface Charge {
  id: string;
  externoId: string;
  status: PaymentStatus;
  copiaECola: string;
  expiraEm: number;
  valorCentavos: number;
  pacoteId: string;
  contaId: string;
}

export interface WebhookEvent {
  externoId: string;
  status: PaymentStatus;
  raw: unknown;
}

export interface PaymentProvider {
  readonly name: string;
  createPixCharge(input: CreateChargeInput): Promise<Charge>;
  verifyWebhook(headers: Headers, body: string): Promise<WebhookEvent>;
}

export interface NfseProvider {
  readonly name: string;
  emitir(input: {
    pagamentoId: string;
    valorCentavos: number;
    descricao: string;
  }): Promise<{ numero: string; status: "mock" | "emitida" }>;
}
