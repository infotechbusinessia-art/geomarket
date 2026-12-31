import {
  ACCOUNT_AI_SOFT_LIMIT,
  decideAiGate,
  decideServiceGate,
  FREE_DAILY,
  GEOMARKET_AI_FRAC,
  geomarketCap,
  SERVICE_FRAC,
  type AiGateDecision,
  type QuotaResource,
} from "@infotech/core";
import type { BancoMedido } from "../db/medido.js";
import type { Banco } from "../db/types.js";
import type { AccountUsageClient } from "./accountUsage.js";

export type UsoDia = {
  requisicoes: number;
  d1_lidas: number;
  d1_gravadas: number;
  neurons: number;
};

const ZERADO: UsoDia = { requisicoes: 0, d1_lidas: 0, d1_gravadas: 0, neurons: 0 };

export function hojeUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function lerUso(db: Banco, dia = hojeUtc()): Promise<UsoDia> {
  const { results } = await db
    .prepare("SELECT requisicoes, d1_lidas, d1_gravadas, neurons FROM uso_dia WHERE dia = ?")
    .bind(dia)
    .all<UsoDia>();
  return results[0] ?? ZERADO;
}

/** Fecha a conta de uma requisição, incluindo a linha que esta própria gravação consome. */
export async function registrarRequisicao(db: BancoMedido, dia = hojeUtc()): Promise<void> {
  await db.cru
    .prepare(
      `INSERT INTO uso_dia (dia, requisicoes, d1_lidas, d1_gravadas) VALUES (?, 1, ?, ?)
       ON CONFLICT (dia) DO UPDATE SET
         requisicoes = requisicoes + 1,
         d1_lidas = d1_lidas + excluded.d1_lidas,
         d1_gravadas = d1_gravadas + excluded.d1_gravadas`,
    )
    .bind(dia, db.lidas + 1, db.gravadas + 1)
    .all();
}

export type Trava = { recurso: QuotaResource; usado: number; teto: number };

/** Primeiro recurso que chegou a 20% da cota grátis do dia. */
export function travaDeServico(uso: UsoDia): Trava | null {
  const usos = [
    ["workers_requests", uso.requisicoes],
    ["d1_reads", uso.d1_lidas],
    ["d1_writes", uso.d1_gravadas],
  ] as const;
  for (const [recurso, usado] of usos) {
    const gate = decideServiceGate({ resource: recurso, usedToday: usado });
    if (!gate.allowed) return { recurso, usado, teto: gate.cap };
  }
  return null;
}

export async function snapshotCotas(db: Banco, dia = hojeUtc()) {
  const uso = await lerUso(db, dia);
  // KV e R2 aparecem zerados porque o Worker não usa nenhum dos dois.
  const usado: Record<QuotaResource, number> = {
    ai_neurons: uso.neurons,
    workers_requests: uso.requisicoes,
    d1_reads: uso.d1_lidas,
    d1_writes: uso.d1_gravadas,
    kv_reads: 0,
    kv_writes: 0,
    r2_ops: 0,
  };
  const recursos = Object.fromEntries(
    (Object.keys(usado) as QuotaResource[]).map((r) => {
      const cap = geomarketCap(r);
      return [
        r,
        {
          usado: usado[r],
          cap,
          frac: r === "ai_neurons" ? GEOMARKET_AI_FRAC : SERVICE_FRAC,
          free_daily: FREE_DAILY[r],
          pct_cap: cap ? Math.round((1000 * usado[r]) / cap) / 10 : 0,
        },
      ];
    }),
  ) as Record<
    QuotaResource,
    { usado: number; cap: number; frac: number; free_daily: number; pct_cap: number }
  >;
  return { dia, recursos, account_ai_soft_limit: ACCOUNT_AI_SOFT_LIMIT };
}

export async function gateWorkersAi(opts: {
  db: Banco;
  usage: AccountUsageClient;
  accountId?: string;
  apiToken?: string;
  mockAccountNeurons?: number | null;
  geomarketFrac?: number;
}): Promise<AiGateDecision> {
  const { neurons } = await lerUso(opts.db);
  const account = await opts.usage.getAccountAiUsage({
    accountId: opts.accountId,
    apiToken: opts.apiToken,
    mockNeurons: opts.mockAccountNeurons,
  });
  return decideAiGate({
    geomarketUsedToday: neurons,
    accountUsedToday: account.neuronsUsed,
    usageFetchOk: account.ok,
    geomarketFrac: opts.geomarketFrac,
  });
}

/** Soma (ou devolve, com valor negativo) neurons e informa o total do dia já atualizado. */
export async function somarNeurons(db: Banco, neurons: number, dia = hojeUtc()): Promise<number> {
  const { results } = await db
    .prepare(
      `INSERT INTO uso_dia (dia, neurons) VALUES (?1, MAX(0, ?2))
       ON CONFLICT (dia) DO UPDATE SET neurons = MAX(0, neurons + ?2)
       RETURNING neurons`,
    )
    .bind(dia, neurons)
    .all<{ neurons: number }>();
  return results[0]?.neurons ?? 0;
}
