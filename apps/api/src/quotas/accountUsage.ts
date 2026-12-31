/**
 * Uso total da conta Cloudflare (Account Analytics) — cache 5 min.
 * Secret: CF_ANALYTICS_TOKEN (Account Analytics Read) + CLOUDFLARE_ACCOUNT_ID / CF_ACCOUNT_ID.
 * Sem token ou com falha: ok=false → fail-safe no teto próprio (não ignora silenciosamente).
 */

import { FREE_DAILY, type QuotaResource } from "@infotech/core";

export type AccountAiUsage = {
  ok: boolean;
  neuronsUsed: number | null;
  fetchedAt: number;
  source: "api" | "cache" | "unavailable" | "mock";
  error?: string;
};

/** Uso agregado da conta no dia (UTC), por recurso Free de referência. */
export type AccountDayUsage = {
  ok: boolean;
  fetchedAt: number;
  source: "api" | "cache" | "unavailable" | "mock";
  error?: string;
  /** null = não medido */
  recursos: Partial<Record<QuotaResource, number | null>>;
  /** Parte do Geo Market medida pelo Analytics (D1 por databaseId) — inclui importações por CLI. */
  proprio?: { d1_reads: number | null; d1_writes: number | null };
};

type CacheEntry = { at: number; value: AccountDayUsage };

/** 5 min — sem polling mais frequente que 15 min via cron (não há cron). */
const DEFAULT_CACHE_MS = 5 * 60_000;

export type AccountUsageFetcher = (accountId: string, token: string, databaseId?: string) => Promise<AccountDayUsage>;

function agoraIsoDia(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Extrai neurons do payload GraphQL/REST da Cloudflare (formato resiliente). */
export function parseNeuronsFromAnalytics(payload: unknown): number | null {
  if (payload == null) return null;
  if (typeof payload === "number" && Number.isFinite(payload)) return payload;
  if (typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.neurons === "number") return obj.neurons;
  if (typeof obj.neuronsUsed === "number") return obj.neuronsUsed;
  const data = obj.data as Record<string, unknown> | undefined;
  const viewer = data?.viewer as Record<string, unknown> | undefined;
  const accounts = viewer?.accounts as Array<Record<string, unknown>> | undefined;
  const first = accounts?.[0];
  const workersAi = (first?.aiInferenceAdaptiveGroups ?? first?.workersAiAdaptiveGroups) as
    | Array<Record<string, unknown>>
    | undefined;
  if (Array.isArray(workersAi) && workersAi.length) {
    let sum = 0;
    for (const g of workersAi) {
      const sumObj = g.sum as Record<string, unknown> | undefined;
      const n = Number(sumObj?.totalNeurons ?? sumObj?.neurons ?? g.neurons ?? 0);
      if (Number.isFinite(n)) sum += n;
    }
    return sum;
  }
  return null;
}

function somarGrupos(
  groups: Array<Record<string, unknown>> | undefined,
  campos: string[],
): number | null {
  if (!Array.isArray(groups) || !groups.length) return null;
  let sum = 0;
  let ok = false;
  for (const g of groups) {
    const s = (g.sum as Record<string, unknown> | undefined) ?? g;
    for (const c of campos) {
      const n = Number(s?.[c] ?? 0);
      if (Number.isFinite(n) && n > 0) {
        sum += n;
        ok = true;
      }
    }
  }
  return ok ? sum : groups.length ? 0 : null;
}

/** Interpreta o JSON GraphQL em contagens por recurso. */
export function parseAccountDayFromAnalytics(payload: unknown): Partial<Record<QuotaResource, number | null>> {
  const out: Partial<Record<QuotaResource, number | null>> = {
    ai_neurons: parseNeuronsFromAnalytics(payload),
  };
  if (payload == null || typeof payload !== "object") return out;
  const data = (payload as Record<string, unknown>).data as Record<string, unknown> | undefined;
  const viewer = data?.viewer as Record<string, unknown> | undefined;
  const accounts = viewer?.accounts as Array<Record<string, unknown>> | undefined;
  const a = accounts?.[0];
  if (!a) return out;

  out.workers_requests = somarGrupos(
    a.workersInvocationsAdaptive as Array<Record<string, unknown>> | undefined,
    ["requests", "sum"],
  );
  // Algumas contas expõem requests em sum.requests
  if (out.workers_requests == null) {
    out.workers_requests = somarGrupos(
      a.workersInvocationsAdaptive as Array<Record<string, unknown>> | undefined,
      ["requests"],
    );
  }

  const kvGrupos = a.kvOperationsAdaptiveGroups as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(kvGrupos)) {
    let leituras = 0;
    let escritas = 0;
    for (const g of kvGrupos) {
      const tipo = String((g.dimensions as Record<string, unknown> | undefined)?.actionType ?? "");
      const n = Number((g.sum as Record<string, unknown> | undefined)?.requests ?? 0) || 0;
      // write/delete/list contam na cota de escrita do Free (1.000/dia); read na de leitura.
      if (tipo === "read") leituras += n;
      else escritas += n;
    }
    out.kv_reads = leituras;
    out.kv_writes = escritas;
  }

  const d1 = a.d1AnalyticsAdaptiveGroups as Array<Record<string, unknown>> | undefined;
  out.d1_reads = somarGrupos(d1, ["rowsRead", "readQueries"]);
  out.d1_writes = somarGrupos(d1, ["rowsWritten", "writeQueries"]);

  return out;
}

/**
 * true se algum recurso medido da conta ≥ corte_pct da cota Free diária.
 * Recursos não medidos (null) são ignorados.
 */
export function contaAcimaDoCorte(
  uso: AccountDayUsage,
  cortePct: number,
): { ativo: boolean; recurso?: QuotaResource; usado?: number; teto?: number } {
  if (!uso.ok) return { ativo: false };
  const frac = Math.min(99, Math.max(50, cortePct)) / 100;
  for (const [recurso, usado] of Object.entries(uso.recursos) as Array<[QuotaResource, number | null | undefined]>) {
    if (usado == null || !Number.isFinite(usado)) continue;
    const free = FREE_DAILY[recurso];
    if (!free) continue;
    const teto = Math.floor(free * frac);
    if (usado >= teto) return { ativo: true, recurso, usado, teto };
  }
  return { ativo: false };
}

export function createAccountUsageClient(opts?: {
  cacheMs?: number;
  fetcher?: AccountUsageFetcher;
  now?: () => number;
}) {
  const cacheMs = opts?.cacheMs ?? DEFAULT_CACHE_MS;
  const now = opts?.now ?? (() => Date.now());
  let cache: CacheEntry | null = null;

  const defaultFetcher: AccountUsageFetcher = async (accountId, token, databaseId) => {
    const today = agoraIsoDia();
    const query = `query {
      viewer {
        accounts(filter: { accountTag: "${accountId}" }) {
          aiInferenceAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z" }
          ) { sum { totalNeurons } }
          workersInvocationsAdaptive(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z" }
          ) { sum { requests } }
          kvOperationsAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z" }
          ) { dimensions { actionType } sum { requests } }
          d1AnalyticsAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z" }
          ) { sum { rowsRead rowsWritten } }${
            databaseId && /^[0-9a-f-]{36}$/.test(databaseId)
              ? `
          geoD1: d1AnalyticsAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z", databaseId: "${databaseId}" }
          ) { sum { rowsRead rowsWritten } }`
              : ""
          }
        }
      }
    }`;
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query }),
    });
    if (!res.ok) {
      return {
        ok: false,
        fetchedAt: now(),
        source: "unavailable",
        error: `HTTP ${res.status}`,
        recursos: {},
      };
    }
    const json = (await res.json()) as { errors?: Array<{ message?: string }> | null };
    const recursos = parseAccountDayFromAnalytics(json);
    const erroGql = Array.isArray(json?.errors) && json.errors.length ? String(json.errors[0]?.message ?? "graphql").slice(0, 120) : "";
    // Exige pelo menos neurons ou requests para considerar ok.
    const temSinal =
      recursos.ai_neurons != null ||
      recursos.workers_requests != null ||
      recursos.d1_reads != null ||
      recursos.kv_reads != null;
    if (!temSinal) {
      return {
        ok: false,
        fetchedAt: now(),
        source: "unavailable",
        error: erroGql ? `GraphQL: ${erroGql}` : "payload sem métricas de conta",
        recursos,
      };
    }
    const contaGql = (json as any)?.data?.viewer?.accounts?.[0];
    const geo = contaGql?.geoD1 as Array<Record<string, unknown>> | undefined;
    const proprio = Array.isArray(geo)
      ? {
          d1_reads: geo.reduce((t, g) => t + (Number((g.sum as any)?.rowsRead) || 0), 0),
          d1_writes: geo.reduce((t, g) => t + (Number((g.sum as any)?.rowsWritten) || 0), 0),
        }
      : undefined;
    return { ok: true, fetchedAt: now(), source: "api", recursos, proprio };
  };

  const fetcher = opts?.fetcher ?? defaultFetcher;

  function paraAi(u: AccountDayUsage): AccountAiUsage {
    return {
      ok: u.ok,
      neuronsUsed: u.recursos.ai_neurons ?? null,
      fetchedAt: u.fetchedAt,
      source: u.source,
      error: u.error,
    };
  }

  return {
    async getAccountDayUsage(input: {
      accountId?: string;
      apiToken?: string;
      databaseId?: string;
      mock?: AccountDayUsage | null;
      mockNeurons?: number | null;
      forceRefresh?: boolean;
    }): Promise<AccountDayUsage> {
      if (input.mock !== undefined) {
        const value: AccountDayUsage =
          input.mock === null
            ? {
                ok: false,
                fetchedAt: now(),
                source: "unavailable",
                error: "mock unavailable",
                recursos: {},
              }
            : input.mock;
        cache = { at: now(), value };
        return value;
      }

      if (input.mockNeurons !== undefined) {
        const value: AccountDayUsage = {
          ok: input.mockNeurons !== null,
          fetchedAt: now(),
          source: input.mockNeurons === null ? "unavailable" : "mock",
          error: input.mockNeurons === null ? "mock unavailable" : undefined,
          recursos: { ai_neurons: input.mockNeurons },
        };
        cache = { at: now(), value };
        return value;
      }

      if (!input.forceRefresh && cache && now() - cache.at < cacheMs) {
        return { ...cache.value, source: cache.value.ok ? "cache" : cache.value.source };
      }

      if (!input.accountId || !input.apiToken) {
        const value: AccountDayUsage = {
          ok: false,
          fetchedAt: now(),
          source: "unavailable",
          error: "corte da conta indisponível",
          recursos: {},
        };
        cache = { at: now(), value };
        return value;
      }

      try {
        const value = await fetcher(input.accountId, input.apiToken, input.databaseId);
        if (!value.ok && !value.error) value.error = "corte da conta indisponível";
        cache = { at: now(), value };
        return value;
      } catch (err) {
        const value: AccountDayUsage = {
          ok: false,
          fetchedAt: now(),
          source: "unavailable",
          error: "corte da conta indisponível",
          recursos: {},
        };
        // Não logar token nem corpo; só tipo do erro em fonte interna.
        void err;
        cache = { at: now(), value };
        return value;
      }
    },

    async getAccountAiUsage(input: {
      accountId?: string;
      apiToken?: string;
      mockNeurons?: number | null;
      forceRefresh?: boolean;
    }): Promise<AccountAiUsage> {
      const day = await this.getAccountDayUsage(input);
      return paraAi(day);
    },

    clearCache() {
      cache = null;
    },
  };
}

export type AccountUsageClient = ReturnType<typeof createAccountUsageClient>;

/** Resolve account id / token a partir do Env (novos nomes + legado). */
export function credenciaisAnalytics(env: {
  CF_ANALYTICS_TOKEN?: string;
  CF_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CF_ACCOUNT_ID?: string;
  D1_DATABASE_ID?: string;
}): { accountId?: string; apiToken?: string; databaseId?: string } {
  return {
    databaseId: env.D1_DATABASE_ID,
    accountId: env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID,
    // Preferir token só de Analytics Read; CF_API_TOKEN legado ainda aceito.
    apiToken: env.CF_ANALYTICS_TOKEN || env.CF_API_TOKEN,
  };
}
