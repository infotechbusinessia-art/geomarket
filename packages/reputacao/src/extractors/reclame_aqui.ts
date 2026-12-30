import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

export function extractReclameAquiAggregates(html: string): SinalAgregado {
  const score =
    html.match(/class="score"[^>]*>([\d.,]+)\/10/i) ||
    html.match(/([\d.,]+)\/10/);
  const reclamacoes = html.match(/([\d.]+)\s*reclama/i);
  const solucao = html.match(/solução:\s*([\d.,]+)\s*%/i) || html.match(/solucao:\s*([\d.,]+)\s*%/i);

  const metricas = stripPersonFields({
    nota_ra: score ? parseFloat(score[1].replace(",", ".")) : null,
    reclamacoes: reclamacoes ? parseInt(reclamacoes[1].replace(/\./g, ""), 10) : null,
    indice_solucao_pct: solucao ? parseFloat(solucao[1].replace(",", ".")) : null,
  });

  return {
    fonte: "reclame_aqui_scrape",
    coletado_em: new Date().toISOString(),
    metricas,
  };
}
