import {
  decideAiGate,
  decideServiceGate,
  FREE_DAILY,
  type AiGateDecision,
  type QuotaResource,
} from "@infotech/core";
import type { Env } from "../ambiente.js";
import type { BancoMedido } from "../db/medido.js";
import type { Banco } from "../db/types.js";
import type { AccountUsageClient } from "./accountUsage.js";
import { contaAcimaDoCorte, credenciaisAnalytics } from "./accountUsage.js";
import {
  cfgComFailSafe,
  fracaoAi,
  fracaoCorteConta,
  corteEfetivoPct,
  fracaoServicos,
  lerCotasConfig,
  type CotasConfigMeta,
} from "./config.js";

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

/** Primeiro recurso próprio que chegou ao teto configurado (% Free do dia). */
export function travaDeServico(uso: UsoDia, servicosFrac = 0.6): Trava | null {
  const usos = [
    ["workers_requests", uso.requisicoes],
    ["d1_reads", uso.d1_lidas],
    ["d1_writes", uso.d1_gravadas],
  ] as const;
  for (const [recurso, usado] of usos) {
    const gate = decideServiceGate({ resource: recurso, usedToday: usado, frac: servicosFrac });
    if (!gate.allowed) return { recurso, usado, teto: gate.cap };
  }
  return null;
}

export type SnapshotCotas = {
  dia: string;
  recursos: Record<
    QuotaResource,
    { usado: number; cap: number; frac: number; free_daily: number; pct_cap: number }
  >;
  config: CotasConfigMeta;
  account_corte_pct: number;
  /** Analytics da conta ok? */
  corte_conta_disponivel: boolean;
  /** Corte 95% (ou config) ativo agora? */
  corte_conta_ativo: boolean;
  alerta_corte?: string;
};

export async function snapshotCotas(
  db: Banco,
  env: Env,
  usage: AccountUsageClient,
  dia = hojeUtc(),
): Promise<SnapshotCotas> {
  const cfgBruto = await lerCotasConfig(env.KV);
  const cred = credenciaisAnalytics(env);
  const conta = await usage.getAccountDayUsage({
    accountId: cred.accountId,
    apiToken: cred.apiToken,
    databaseId: cred.databaseId,
    mockNeurons: mockNeuronsEnv(env),
  });
  const cfg = cfgComFailSafe(cfgBruto, conta.ok);
  const uso = await lerUso(db, dia);
  const aiFrac = fracaoAi(cfg);
  const svcFrac = fracaoServicos(cfg);
  // KV/R2 do Geo Market: contador próprio ainda não instrumentado → 0.
  const usado: Record<QuotaResource, number> = {
    ai_neurons: uso.neurons,
    workers_requests: uso.requisicoes,
    // D1: o maior entre o contador do app e o Analytics por databaseId (inclui importações por CLI).
    d1_reads: Math.max(uso.d1_lidas, conta.proprio?.d1_reads ?? 0),
    d1_writes: Math.max(uso.d1_gravadas, conta.proprio?.d1_writes ?? 0),
    kv_reads: 0,
    kv_writes: 0,
    r2_ops: 0,
  };
  const recursos = Object.fromEntries(
    (Object.keys(usado) as QuotaResource[]).map((r) => {
      const frac = r === "ai_neurons" ? aiFrac : svcFrac;
      const cap = Math.floor(FREE_DAILY[r] * frac);
      return [
        r,
        {
          usado: usado[r],
          cap,
          frac,
          free_daily: FREE_DAILY[r],
          pct_cap: cap ? Math.round((1000 * usado[r]) / cap) / 10 : 0,
        },
      ];
    }),
  ) as SnapshotCotas["recursos"];

  const corte = contaAcimaDoCorte(conta, corteEfetivoPct(cfgBruto));
  return {
    dia,
    recursos,
    // Config do KV/default (o que o admin gravou); caps em `recursos` já aplicam fail-safe.
    config: cfgBruto,
    account_corte_pct: corteEfetivoPct(cfgBruto),
    corte_conta_disponivel: conta.ok,
    corte_conta_ativo: corte.ativo,
    alerta_corte: conta.ok ? undefined : "corte da conta indisponível",
  };
}

function mockNeuronsEnv(env: Env): number | null | undefined {
  if (env.MOCK_ACCOUNT_AI_NEURONS === "unavailable") return null;
  if (env.MOCK_ACCOUNT_AI_NEURONS) return Number(env.MOCK_ACCOUNT_AI_NEURONS);
  return undefined;
}

export async function gateWorkersAi(opts: {
  db: Banco;
  env: Env;
  usage: AccountUsageClient;
  mockAccountNeurons?: number | null;
}): Promise<AiGateDecision & { cfg: CotasConfigMeta; corteContaAtivo: boolean }> {
  const cfgBruto = await lerCotasConfig(opts.env.KV);
  const cred = credenciaisAnalytics(opts.env);
  const conta = await opts.usage.getAccountDayUsage({
    accountId: cred.accountId,
    apiToken: cred.apiToken,
    databaseId: cred.databaseId,
    mockNeurons: opts.mockAccountNeurons,
  });
  const cfg = cfgComFailSafe(cfgBruto, conta.ok);
  const { neurons } = await lerUso(opts.db);
  const corte = contaAcimaDoCorte(conta, corteEfetivoPct(cfgBruto));
  if (corte.ativo) {
    return {
      allowed: false,
      reason: "account_soft_limit",
      geomarketUsed: neurons,
      geomarketCap: Math.floor(FREE_DAILY.ai_neurons * fracaoAi(cfg)),
      accountUsed: conta.recursos.ai_neurons ?? null,
      accountCap: FREE_DAILY.ai_neurons,
      accountSoftLimitActive: true,
      message: `Conta Cloudflare acima de ${corteEfetivoPct(cfgBruto)}% da cota grátis diária — Geo Market pausa IA e escritas até o dia seguinte (UTC).`,
      cfg: cfgBruto,
      corteContaAtivo: true,
    };
  }
  const decision = decideAiGate({
    geomarketUsedToday: neurons,
    accountUsedToday: conta.recursos.ai_neurons ?? null,
    usageFetchOk: conta.ok,
    geomarketFrac: fracaoAi(cfg),
    softLimit: fracaoCorteConta(cfgBruto),
  });
  return { ...decision, cfg: cfgBruto, corteContaAtivo: false };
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

/** Estado de corte da conta para o middleware (503). */
export async function estadoCorteConta(
  env: Env,
  usage: AccountUsageClient,
): Promise<{
  ativo: boolean;
  disponivel: boolean;
  alerta?: string;
  cfg: CotasConfigMeta;
  proprio?: { d1_reads: number | null; d1_writes: number | null };
}> {
  const cfg = await lerCotasConfig(env.KV);
  const cred = credenciaisAnalytics(env);
  const conta = await usage.getAccountDayUsage({
    accountId: cred.accountId,
    apiToken: cred.apiToken,
    databaseId: cred.databaseId,
    mockNeurons: mockNeuronsEnv(env),
  });
  const corte = contaAcimaDoCorte(conta, corteEfetivoPct(cfg));
  return {
    ativo: corte.ativo,
    disponivel: conta.ok,
    alerta: conta.ok ? undefined : "corte da conta indisponível",
    cfg,
    proprio: conta.proprio,
  };
}
