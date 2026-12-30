/**
 * Consulta uso total de Workers AI da conta (Cloudflare Analytics API)
 * com cache curto. Fail-closed quando a consulta falha.
 */

export type AccountAiUsage = {
  ok: boolean;
  neuronsUsed: number | null;
  fetchedAt: number;
  source: "api" | "cache" | "unavailable" | "mock";
  error?: string;
};

type CacheEntry = { at: number; value: AccountAiUsage };

const DEFAULT_CACHE_MS = 60_000;

export type UsageFetcher = (accountId: string, token: string) => Promise<AccountAiUsage>;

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
  const workersAi = first?.workersAiAdaptiveGroups as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(workersAi) && workersAi.length) {
    let sum = 0;
    for (const g of workersAi) {
      const sumObj = g.sum as Record<string, unknown> | undefined;
      const n = Number(sumObj?.neurons ?? g.neurons ?? 0);
      if (Number.isFinite(n)) sum += n;
    }
    return sum;
  }
  return null;
}

export function createAccountUsageClient(opts?: {
  cacheMs?: number;
  fetcher?: UsageFetcher;
  now?: () => number;
}) {
  const cacheMs = opts?.cacheMs ?? DEFAULT_CACHE_MS;
  const now = opts?.now ?? (() => Date.now());
  let cache: CacheEntry | null = null;

  const defaultFetcher: UsageFetcher = async (accountId, token) => {
    const today = new Date().toISOString().slice(0, 10);
    const query = `query {
      viewer {
        accounts(filter: { accountTag: "${accountId}" }) {
          workersAiAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: "${today}T00:00:00Z", datetime_lt: "${today}T23:59:59Z" }
          ) { sum { neurons } }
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
        neuronsUsed: null,
        fetchedAt: now(),
        source: "unavailable",
        error: `HTTP ${res.status}`,
      };
    }
    const json = await res.json();
    const neurons = parseNeuronsFromAnalytics(json);
    if (neurons === null) {
      return {
        ok: false,
        neuronsUsed: null,
        fetchedAt: now(),
        source: "unavailable",
        error: "payload sem neurons",
      };
    }
    return { ok: true, neuronsUsed: neurons, fetchedAt: now(), source: "api" };
  };

  const fetcher = opts?.fetcher ?? defaultFetcher;

  return {
    async getAccountAiUsage(input: {
      accountId?: string;
      apiToken?: string;
      /** Em testes / local sem token: força mock com valor conhecido */
      mockNeurons?: number | null;
      forceRefresh?: boolean;
    }): Promise<AccountAiUsage> {
      if (input.mockNeurons !== undefined) {
        const value: AccountAiUsage = {
          ok: input.mockNeurons !== null,
          neuronsUsed: input.mockNeurons,
          fetchedAt: now(),
          source: input.mockNeurons === null ? "unavailable" : "mock",
          error: input.mockNeurons === null ? "mock unavailable" : undefined,
        };
        cache = { at: now(), value };
        return value;
      }

      if (
        !input.forceRefresh &&
        cache &&
        now() - cache.at < cacheMs
      ) {
        return { ...cache.value, source: cache.value.ok ? "cache" : cache.value.source };
      }

      if (!input.accountId || !input.apiToken) {
        const value: AccountAiUsage = {
          ok: false,
          neuronsUsed: null,
          fetchedAt: now(),
          source: "unavailable",
          error: "CF_ACCOUNT_ID ou CF_API_TOKEN ausente — fail-closed",
        };
        cache = { at: now(), value };
        return value;
      }

      try {
        const value = await fetcher(input.accountId, input.apiToken);
        cache = { at: now(), value };
        return value;
      } catch (err) {
        const value: AccountAiUsage = {
          ok: false,
          neuronsUsed: null,
          fetchedAt: now(),
          source: "unavailable",
          error: (err as Error).message,
        };
        cache = { at: now(), value };
        return value;
      }
    },
    clearCache() {
      cache = null;
    },
  };
}

export type AccountUsageClient = ReturnType<typeof createAccountUsageClient>;
