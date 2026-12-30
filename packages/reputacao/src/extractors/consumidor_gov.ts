import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

export interface ConsumidorGovRow {
  cnpj: string;
  razao: string;
  total: number;
  respondidas: number;
  pctResolvidas: number;
  notaMedia: number;
  tempoRespostaDias: number;
  periodo: string;
}

/** Parse CSV agregado (fixture ou export MJ). */
export function parseConsumidorGovCsv(csv: string): ConsumidorGovRow[] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const rows: ConsumidorGovRow[] = [];
  for (const line of lines.slice(1)) {
    const cols = line.split(",");
    if (cols.length < 8) continue;
    const cnpj = cols[0].replace(/[^\dA-Za-z]/g, "").toUpperCase();
    rows.push({
      cnpj,
      razao: cols[1],
      total: Number(cols[2]) || 0,
      respondidas: Number(cols[3]) || 0,
      pctResolvidas: Number(cols[4]) || 0,
      notaMedia: Number(cols[5]) || 0,
      tempoRespostaDias: Number(cols[6]) || 0,
      periodo: cols[7],
    });
  }
  return rows;
}

export function sinalFromConsumidorGov(row: ConsumidorGovRow): SinalAgregado {
  return {
    fonte: "consumidor_gov",
    coletado_em: new Date().toISOString(),
    metricas: stripPersonFields({
      reclamacoes: row.total,
      respondidas: row.respondidas,
      pct_resolvidas: row.pctResolvidas,
      nota_media: row.notaMedia,
      tempo_resposta_dias: row.tempoRespostaDias,
      periodo: row.periodo,
    }),
  };
}

export function matchByCnpjOrRazao(
  rows: ConsumidorGovRow[],
  cnpj: string,
  razao?: string,
): ConsumidorGovRow | null {
  const clean = cnpj.replace(/[^\dA-Za-z]/g, "").toUpperCase();
  const byCnpj = rows.find((r) => r.cnpj.includes(clean.slice(0, 8)) || clean.includes(r.cnpj.slice(0, 8)));
  if (byCnpj) return byCnpj;
  if (!razao) return null;
  const needle = razao.toUpperCase().slice(0, 12);
  return rows.find((r) => r.razao.toUpperCase().includes(needle)) ?? null;
}
