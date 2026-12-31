/**
 * Cotas Free compartilhadas (conta InvestX) — Geo Market nunca pode gerar cobrança.
 *
 * Workers AI:
 *  - teto próprio (sempre): GEOMARKET_AI_FRAC (15%) via contador próprio no D1 (uso_dia)
 *  - soft 70% da conta: só com analytics; sem CF_API_TOKEN fica inativo e a IA
 *    segue até o cap de 15% pelos contadores próprios
 *
 * Demais serviços Free: no máximo SERVICE_FRAC (20%) da cota diária grátis,
 * com contadores próprios do Geo Market.
 */

export const QUOTA_PREFIX = "geomarket-";

/** Fração máxima de neurons Workers AI reservada ao Geo Market */
export const GEOMARKET_AI_FRAC = 0.15;

/** Se a conta inteira passar deste % da cota grátis de neurons, Geo Market desliga a IA */
export const ACCOUNT_AI_SOFT_LIMIT = 0.7;

/** Fração máxima da cota Free diária por serviço (Workers req, KV, D1, R2) */
export const SERVICE_FRAC = 0.2;

/**
 * Cotas Free diárias de referência (plano Free Cloudflare — valores documentados
 * para o corte local; ajustar via env se a Cloudflare mudar).
 * Fonte: docs Cloudflare Free (Workers/KV/D1/R2/Workers AI).
 */
export const FREE_DAILY = {
  /** Neurons Workers AI (cota diária aproximada do plano Free) */
  ai_neurons: 10_000,
  /** Requisições Workers (1e5/dia no Free — usamos como teto diário de referência) */
  workers_requests: 100_000,
  /** Leituras KV */
  kv_reads: 100_000,
  /** Escritas KV */
  kv_writes: 1_000,
  /** Linhas lidas D1 */
  d1_reads: 5_000_000,
  /** Linhas gravadas D1 */
  d1_writes: 100_000,
  /** Operações R2 Classe A (escrita) — Free tem limite mensal; diário derivado */
  r2_ops: 1_000,
} as const;

export type QuotaResource = keyof typeof FREE_DAILY;

export type AiGateDecision =
  | {
      allowed: true;
      reason: "ok" | "ok_without_account_analytics";
      geomarketUsed: number;
      geomarketCap: number;
      accountUsed: number | null;
      accountCap: number;
      accountSoftLimitActive: boolean;
    }
  | {
      allowed: false;
      reason: "geomarket_cap" | "account_soft_limit" | "cutoff";
      geomarketUsed: number;
      geomarketCap: number;
      accountUsed: number | null;
      accountCap: number;
      accountSoftLimitActive: boolean;
      message: string;
    };

export function geomarketCap(resource: QuotaResource, frac = SERVICE_FRAC): number {
  const base = FREE_DAILY[resource];
  if (resource === "ai_neurons") {
    return Math.floor(base * GEOMARKET_AI_FRAC);
  }
  return Math.floor(base * frac);
}

export function decideAiGate(input: {
  geomarketUsedToday: number;
  accountUsedToday: number | null;
  accountCap?: number;
  geomarketFrac?: number;
  softLimit?: number;
  /** analytics da conta disponível? soft 70% só se true */
  usageFetchOk: boolean;
}): AiGateDecision {
  const accountCap = input.accountCap ?? FREE_DAILY.ai_neurons;
  const geoCap = Math.floor(accountCap * (input.geomarketFrac ?? GEOMARKET_AI_FRAC));
  const soft = input.softLimit ?? ACCOUNT_AI_SOFT_LIMIT;
  const geoUsed = Math.max(0, input.geomarketUsedToday);
  const accountAnalytics =
    Boolean(input.usageFetchOk) && input.accountUsedToday !== null;

  // Cap próprio (15%) — sempre, via contadores D1/KV
  if (geoUsed >= geoCap) {
    return {
      allowed: false,
      reason: "geomarket_cap",
      geomarketUsed: geoUsed,
      geomarketCap: geoCap,
      accountUsed: accountAnalytics ? input.accountUsedToday : null,
      accountCap,
      accountSoftLimitActive: accountAnalytics,
      message: `Teto Geo Market (${Math.round((input.geomarketFrac ?? GEOMARKET_AI_FRAC) * 100)}% da cota) atingido — corte automático até o dia seguinte.`,
    };
  }

  // Soft 70% da conta: só com analytics; sem token fica inativo (IA segue no cap 15%)
  if (accountAnalytics) {
    const accountUsed = input.accountUsedToday as number;
    if (accountUsed >= accountCap * soft) {
      return {
        allowed: false,
        reason: "account_soft_limit",
        geomarketUsed: geoUsed,
        geomarketCap: geoCap,
        accountUsed,
        accountCap,
        accountSoftLimitActive: true,
        message: `Conta acima de ${Math.round(soft * 100)}% da cota diária de neurons — Geo Market desliga a IA até o dia seguinte.`,
      };
    }
    return {
      allowed: true,
      reason: "ok",
      geomarketUsed: geoUsed,
      geomarketCap: geoCap,
      accountUsed,
      accountCap,
      accountSoftLimitActive: true,
    };
  }

  return {
    allowed: true,
    reason: "ok_without_account_analytics",
    geomarketUsed: geoUsed,
    geomarketCap: geoCap,
    accountUsed: null,
    accountCap,
    accountSoftLimitActive: false,
  };
}

export function decideServiceGate(input: {
  resource: Exclude<QuotaResource, "ai_neurons">;
  usedToday: number;
  frac?: number;
}): { allowed: boolean; used: number; cap: number; message?: string } {
  const cap = geomarketCap(input.resource, input.frac ?? SERVICE_FRAC);
  const used = Math.max(0, input.usedToday);
  if (used >= cap) {
    return {
      allowed: false,
      used,
      cap,
      message: `Cota Geo Market (${Math.round((input.frac ?? SERVICE_FRAC) * 100)}% Free) de ${input.resource} esgotada — 429 / somente leitura até o dia seguinte.`,
    };
  }
  return { allowed: true, used, cap };
}

export function assertGeomarketName(name: string): boolean {
  return name.startsWith(QUOTA_PREFIX);
}
