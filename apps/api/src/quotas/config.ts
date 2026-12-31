/**
 * Tetos de cota em runtime (KV `config:cotas`), sem redeploy.
 * Teto próprio máximo permanente: 80% (InvestX ≥ 20%). Temporário default: 60%.
 */

export type CotasConfig = {
  /** % da cota free diária de Workers AI reservada ao Geo Market (1–80). */
  workers_ai_pct: number;
  /** % da cota free diária dos demais serviços (1–80). */
  servicos_pct: number;
  /** % do uso total da conta Free que dispara corte do Geo Market (50–99). */
  corte_conta_pct: number;
};

export type CotasConfigMeta = CotasConfig & {
  fonte: "kv" | "default";
  /** true se o valor efetivo foi limitado pelo teto 80%. */
  clamped: boolean;
};

export const COTAS_KV_KEY = "config:cotas";
export const COTAS_MAX_PROPRIO = 80;
export const COTAS_DEFAULT: CotasConfig = {
  workers_ai_pct: 60,
  servicos_pct: 60,
  corte_conta_pct: 95,
};

const CACHE_MS = 60_000;

type Cache = { at: number; value: CotasConfigMeta };
let cache: Cache | null = null;

export type KvLike = {
  get(key: string, type?: "text" | "json"): Promise<string | null | unknown>;
  put(key: string, value: string): Promise<void>;
};

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function clamp(n: number, min: number, max: number): { value: number; clamped: boolean } {
  if (n < min) return { value: min, clamped: true };
  if (n > max) return { value: max, clamped: true };
  return { value: n, clamped: false };
}

/** Valida e normaliza. Valores inválidos → defaults. workers_ai/servicos nunca > 80. */
export function validarCotasConfig(raw: unknown): CotasConfigMeta {
  if (raw == null || typeof raw !== "object") {
    return { ...COTAS_DEFAULT, fonte: "default", clamped: false };
  }
  const o = raw as Record<string, unknown>;
  const aiIn = num(o.workers_ai_pct);
  const svcIn = num(o.servicos_pct);
  const corteIn = num(o.corte_conta_pct);
  if (aiIn == null || svcIn == null || corteIn == null) {
    return { ...COTAS_DEFAULT, fonte: "default", clamped: false };
  }
  const ai = clamp(Math.round(aiIn), 1, COTAS_MAX_PROPRIO);
  const svc = clamp(Math.round(svcIn), 1, COTAS_MAX_PROPRIO);
  const corte = clamp(Math.round(corteIn), 50, 99);
  // Se veio lixo extremo (ex.: negativo absurdo já clampado), ok; fonte kv se havia JSON parseável.
  return {
    workers_ai_pct: ai.value,
    servicos_pct: svc.value,
    corte_conta_pct: corte.value,
    fonte: "kv",
    clamped: ai.clamped || svc.clamped || corte.clamped,
  };
}

export function limparCacheCotas(): void {
  cache = null;
}

export async function lerCotasConfig(
  kv: KvLike | undefined,
  opts?: { now?: () => number; force?: boolean },
): Promise<CotasConfigMeta> {
  const now = opts?.now ?? Date.now;
  if (!opts?.force && cache && now() - cache.at < CACHE_MS) {
    return cache.value;
  }
  if (!kv) {
    const value = { ...COTAS_DEFAULT, fonte: "default" as const, clamped: false };
    cache = { at: now(), value };
    return value;
  }
  try {
    const bruto = await kv.get(COTAS_KV_KEY, "text");
    let parsed: unknown = null;
    if (typeof bruto === "string" && bruto.trim()) {
      try {
        parsed = JSON.parse(bruto);
      } catch {
        parsed = null;
      }
    } else if (bruto && typeof bruto === "object") {
      parsed = bruto;
    }
    const value =
      parsed == null
        ? { ...COTAS_DEFAULT, fonte: "default" as const, clamped: false }
        : validarCotasConfig(parsed);
    // JSON existia mas inválido → validar devolve default com fonte default se campos faltam;
    // se veio objeto com campos, fonte kv.
    cache = { at: now(), value };
    return value;
  } catch {
    const value = { ...COTAS_DEFAULT, fonte: "default" as const, clamped: false };
    cache = { at: now(), value };
    return value;
  }
}

export async function gravarCotasConfig(kv: KvLike, cfg: CotasConfig): Promise<CotasConfigMeta> {
  const meta = validarCotasConfig(cfg);
  const limpo: CotasConfig = {
    workers_ai_pct: meta.workers_ai_pct,
    servicos_pct: meta.servicos_pct,
    corte_conta_pct: meta.corte_conta_pct,
  };
  await kv.put(COTAS_KV_KEY, JSON.stringify(limpo));
  limparCacheCotas();
  return { ...meta, fonte: "kv" };
}

export function fracaoAi(cfg: CotasConfig): number {
  return cfg.workers_ai_pct / 100;
}

export function fracaoServicos(cfg: CotasConfig): number {
  return cfg.servicos_pct / 100;
}

/**
 * Corte efetivo da conta: com teto próprio acima de 60%, o corte cai para no máx. 90%
 * (margem para o atraso do Analytics + cache de 5 min). Com teto ≤ 60%, vale o configurado (padrão 95%).
 */
export function corteEfetivoPct(cfg: CotasConfig): number {
  const alto = cfg.workers_ai_pct > 60 || cfg.servicos_pct > 60;
  return alto ? Math.min(cfg.corte_conta_pct, 90) : cfg.corte_conta_pct;
}

export function fracaoCorteConta(cfg: CotasConfig): number {
  return corteEfetivoPct(cfg) / 100;
}

/** Fail-safe: sem analytics da conta, usa no máx. 60% no teto próprio. */
export function cfgComFailSafe(cfg: CotasConfig, analyticsOk: boolean): CotasConfig {
  if (analyticsOk) return cfg;
  return {
    ...cfg,
    workers_ai_pct: Math.min(cfg.workers_ai_pct, 60),
    servicos_pct: Math.min(cfg.servicos_pct, 60),
  };
}
