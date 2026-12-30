import {
  decideAiGate,
  decideServiceGate,
  FREE_DAILY,
  GEOMARKET_AI_FRAC,
  ACCOUNT_AI_SOFT_LIMIT,
  SERVICE_FRAC,
  type QuotaResource,
  type AiGateDecision,
} from "@infotech/core";
import type { AppDb } from "../db/memory.js";
import type { AccountUsageClient } from "./accountUsage.js";

export type ServiceResource = Exclude<QuotaResource, "ai_neurons">;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function getCounter(db: AppDb, recurso: string, dia = todayUtc()): Promise<number> {
  const row = await db
    .prepare("SELECT usado FROM cota_uso_dia WHERE dia = ? AND recurso = ?")
    .bind(dia, recurso)
    .first<{ usado: number }>();
  return Number(row?.usado ?? 0);
}

export async function bumpCounter(
  db: AppDb,
  recurso: string,
  delta = 1,
  dia = todayUtc(),
): Promise<number> {
  const atual = await getCounter(db, recurso, dia);
  const next = atual + delta;
  if (atual === 0) {
    await db
      .prepare("INSERT INTO cota_uso_dia (dia, recurso, usado) VALUES (?, ?, ?)")
      .bind(dia, recurso, next)
      .run();
  } else {
    await db
      .prepare("UPDATE cota_uso_dia SET usado = ? WHERE dia = ? AND recurso = ?")
      .bind(next, dia, recurso)
      .run();
  }
  return next;
}

export async function snapshotCotas(db: AppDb, dia = todayUtc()) {
  const resources: QuotaResource[] = [
    "ai_neurons",
    "workers_requests",
    "kv_reads",
    "kv_writes",
    "d1_reads",
    "d1_writes",
    "r2_ops",
  ];
  const out: Record<
    string,
    { usado: number; cap: number; frac: number; free_daily: number; pct_cap: number }
  > = {};
  for (const r of resources) {
    const usado = await getCounter(db, r, dia);
    const frac = r === "ai_neurons" ? GEOMARKET_AI_FRAC : SERVICE_FRAC;
    const free = FREE_DAILY[r];
    const cap = Math.floor(free * frac);
    out[r] = {
      usado,
      cap,
      frac,
      free_daily: free,
      pct_cap: cap ? Math.round((1000 * usado) / cap) / 10 : 0,
    };
  }
  return { dia, recursos: out, account_ai_soft_limit: ACCOUNT_AI_SOFT_LIMIT };
}

export async function checkServiceOr429(
  db: AppDb,
  resource: ServiceResource,
): Promise<{ ok: true } | { ok: false; status: 429; body: Record<string, unknown> }> {
  const used = await getCounter(db, resource);
  const gate = decideServiceGate({ resource, usedToday: used });
  if (!gate.allowed) {
    return {
      ok: false,
      status: 429,
      body: {
        error: gate.message,
        resource,
        used: gate.used,
        cap: gate.cap,
        modo: resource.includes("writes") || resource === "r2_ops" ? "somente_leitura" : "bloqueado",
        ate: "dia seguinte (UTC)",
      },
    };
  }
  return { ok: true };
}

export async function gateWorkersAi(opts: {
  db: AppDb;
  usage: AccountUsageClient;
  accountId?: string;
  apiToken?: string;
  mockAccountNeurons?: number | null;
  geomarketFrac?: number;
}): Promise<AiGateDecision> {
  const geoUsed = await getCounter(opts.db, "ai_neurons");
  const account = await opts.usage.getAccountAiUsage({
    accountId: opts.accountId,
    apiToken: opts.apiToken,
    mockNeurons: opts.mockAccountNeurons,
  });
  return decideAiGate({
    geomarketUsedToday: geoUsed,
    accountUsedToday: account.neuronsUsed,
    usageFetchOk: account.ok,
    geomarketFrac: opts.geomarketFrac,
  });
}
