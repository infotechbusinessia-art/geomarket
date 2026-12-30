import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

/**
 * Extrai APENAS nota e quantidade de avaliações.
 * Descarta nomes, fotos e textos de review.
 */
export function extractGoogleMapsAggregates(html: string): SinalAgregado {
  const aria = html.match(
    /aria-label="\s*([\d.,]+)\s*estrelas?\s+([\d.]+)\s*avalia/i,
  );
  const ratingOnly =
    html.match(/class="fontBodyMedium">\s*([\d.,]+)\s*</i) ||
    html.match(/>([\d],[\d])</);
  const countOnly = html.match(/([\d.]+)\s*avalia/i);

  let nota: number | null = null;
  let qtd: number | null = null;

  if (aria) {
    nota = parseFloat(aria[1].replace(",", "."));
    qtd = parseInt(aria[2].replace(/\./g, ""), 10);
  } else if (ratingOnly) {
    nota = parseFloat(ratingOnly[1].replace(",", "."));
  }
  if (qtd == null && countOnly) {
    qtd = parseInt(countOnly[1].replace(/\./g, ""), 10);
  }

  // Garante que nenhum bloco de review/pessoa vaze
  const metricas = stripPersonFields({
    nota_media: Number.isFinite(nota) ? nota : null,
    qtd_avaliacoes: Number.isFinite(qtd as number) ? qtd : null,
  });

  return {
    fonte: "google_maps_scrape",
    coletado_em: new Date().toISOString(),
    metricas,
  };
}
