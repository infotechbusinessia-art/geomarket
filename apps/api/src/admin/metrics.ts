/**
 * Monta o payload do painel admin a partir de metrics.json (carga) + D1 (negócio/cotas).
 * LGPD: nenhum dado pessoal de pessoa natural; MEI só em contagens.
 */

import type { AppDb } from "../db/memory.js";
import { snapshotCotas } from "../quotas/counters.js";
import type { AccountAiUsage } from "../quotas/accountUsage.js";

export type MetricsSnapshot = Record<string, unknown>;

/** Remove qualquer chave que possa vazar PII de PN ou lista de MEI. */
export function sanitizeAdminMetrics(raw: MetricsSnapshot): MetricsSnapshot {
  const clone = JSON.parse(JSON.stringify(raw)) as MetricsSnapshot;
  // nunca expor listas nominais
  delete clone.leads;
  delete clone.pessoa_natural_lista;
  delete clone.mei_lista;
  delete clone.emails;
  delete clone.telefones;
  const cobertura = clone.cobertura as Record<string, unknown> | undefined;
  if (cobertura) {
    // mantém só contagem agregada de PN
    delete cobertura.detalhes_pn;
  }
  return clone;
}

export async function loadCargaMetrics(
  env: {
    PUBLIC_BUCKET?: R2Bucket;
    PUBLIC_DATA_BASE_URL?: string;
    DATA_VERSION?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<MetricsSnapshot | null> {
  const version = env.DATA_VERSION ?? "2026-11-real";
  // 1) R2
  if (env.PUBLIC_BUCKET) {
    const obj =
      (await env.PUBLIC_BUCKET.get(`v/${version}/metrics.json`)) ||
      (await env.PUBLIC_BUCKET.get("metrics-current.json"));
    if (obj) {
      return JSON.parse(await obj.text()) as MetricsSnapshot;
    }
  }
  // 2) HTTP local / CDN
  const base = (env.PUBLIC_DATA_BASE_URL ?? "/data").replace(/\/$/, "");
  for (const path of [`${base}/v/${version}/metrics.json`, `${base}/metrics-current.json`]) {
    try {
      const url = path.startsWith("http") ? path : `http://127.0.0.1${path.startsWith("/") ? "" : "/"}${path}`;
      // relative paths are resolved by the caller in Node preview
      if (!path.startsWith("http") && !path.startsWith("/data")) continue;
      if (path.startsWith("/data")) {
        // handled by Node server; Worker needs absolute
        continue;
      }
      const res = await fetchImpl(url);
      if (res.ok) return (await res.json()) as MetricsSnapshot;
    } catch {
      /* next */
    }
  }
  return null;
}

export async function negocioFromDb(db: AppDb) {
  const usuarios = await db.prepare("SELECT COUNT(*) AS n FROM conta").first<{ n: number }>();
  const pagamentos = await db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(valor_centavos),0) AS centavos FROM pagamento WHERE status = ?")
    .bind("approved")
    .first<{ n: number; centavos: number }>();
  const compras = await db
    .prepare("SELECT COALESCE(SUM(qtd_leads),0) AS leads, COALESCE(SUM(creditos),0) AS creditos FROM compra")
    .first<{ leads: number; creditos: number }>();
  const dia = new Date().toISOString().slice(0, 10);
  const ia = await db
    .prepare("SELECT COALESCE(SUM(perguntas),0) AS n FROM ia_uso WHERE dia = ?")
    .bind(dia)
    .first<{ n: number }>();

  const buscas = await db
    .prepare(
      "SELECT query_norm, COUNT(*) AS n, SUM(CASE WHEN resultados = 0 THEN 1 ELSE 0 END) AS sem FROM busca_evento GROUP BY query_norm ORDER BY n DESC LIMIT 20",
    )
    .all<{ query_norm: string; n: number; sem: number }>();

  const semResultado = await db
    .prepare(
      "SELECT query_norm, COUNT(*) AS n FROM busca_evento WHERE resultados = 0 GROUP BY query_norm ORDER BY n DESC LIMIT 20",
    )
    .all<{ query_norm: string; n: number }>();

  return {
    usuarios: Number(usuarios?.n ?? 0),
    pix_aprovados: Number(pagamentos?.n ?? 0),
    creditos_vendidos_pix_simulado: Math.round(Number(pagamentos?.centavos ?? 0) / 100), // valor R$ aprox; créditos via pacote no extrato
    leads_entregues: Number(compras?.leads ?? 0),
    creditos_consumidos_leads: Number(compras?.creditos ?? 0),
    ia_perguntas_hoje: Number(ia?.n ?? 0),
    ia_limite_dia: 5,
    buscas_mais_feitas: (buscas.results ?? []).map((b) => ({
      query: b.query_norm,
      total: Number(b.n),
      sem_resultado: Number(b.sem),
    })),
    buscas_sem_resultado: (semResultado.results ?? []).map((b) => ({
      query: b.query_norm,
      total: Number(b.n),
    })),
  };
}

export async function fontesFromDb(db: AppDb) {
  const rows = await db.prepare("SELECT * FROM fonte_saude").all<Record<string, unknown>>();
  if (!rows.results?.length) return null;
  const out: Record<string, unknown> = {};
  for (const r of rows.results) {
    out[String(r.fonte)] = {
      ligado: Boolean(r.ligado),
      ultimo_sucesso: r.ultimo_sucesso,
      bloqueios_429: Number(r.bloqueios_429 ?? 0),
      limite_diario: r.limite_diario,
      usado_hoje: Number(r.usado_hoje ?? 0),
      motivo_off: r.motivo_off,
    };
  }
  return out;
}

export async function buildAdminDashboard(opts: {
  db: AppDb;
  carga: MetricsSnapshot | null;
  accountAi: AccountAiUsage;
}): Promise<MetricsSnapshot> {
  const base = opts.carga ? sanitizeAdminMetrics(opts.carga) : {};
  const cotas = await snapshotCotas(opts.db);
  const negocio = await negocioFromDb(opts.db);
  const fontesDb = await fontesFromDb(opts.db);

  const saude = (base.saude as Record<string, unknown>) ?? {};
  const workersAi = {
    ...((saude.workers_ai as object) ?? {}),
    neurons_usados_hoje_geomarket: cotas.recursos.ai_neurons.usado,
    teto_geomarket: cotas.recursos.ai_neurons.cap,
    fracao_geomarket: cotas.recursos.ai_neurons.frac,
    account_neurons_hoje: opts.accountAi.neuronsUsed,
    account_soft_limit: cotas.account_ai_soft_limit,
    account_usage_ok: opts.accountAi.ok,
    account_usage_source: opts.accountAi.source,
    // Soft 70% só com analytics; sem token a IA segue no cap 15% próprio
    account_soft_limit_active: opts.accountAi.ok,
    corte_fail_closed: false,
    nota_sem_analytics:
      opts.accountAi.ok
        ? null
        : "Sem CF_API_TOKEN/Account Analytics: soft 70% da conta inativo; cap Geo Market 15% via cota_uso_dia",
  };

  return {
    ...base,
    gerado_em_painel: new Date().toISOString(),
    fonte_carga: opts.carga ? "metrics.json" : "ausente",
    negocio: { ...((base.negocio as object) ?? {}), ...negocio },
    saude: {
      ...saude,
      workers_ai: workersAi,
      cotas_free: cotas.recursos,
      fontes: fontesDb ?? saude.fontes,
      travas: {
        ai_geomarket_pct: Math.round(cotas.recursos.ai_neurons.frac * 100),
        ai_account_soft_pct: Math.round(cotas.account_ai_soft_limit * 100),
        ai_account_soft_requires_analytics: true,
        ai_fail_closed: false,
        servicos_pct: 20,
        prefixo: "geomarket-",
      },
    },
  };
}

/** Converte tabelas do dashboard em CSV (sem PII). */
export function tableToCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(columns.map((c) => esc(row[c])).join(","));
  }
  return lines.join("\n") + "\n";
}
