import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

function parsePtCount(raw: string): number {
  const t = raw.toLowerCase().replace(/\s/g, "").replace(",", ".");
  if (t.includes("mil")) return Math.round(parseFloat(t) * 1000);
  if (t.includes("mi")) return Math.round(parseFloat(t) * 1_000_000);
  return parseInt(t.replace(/\D/g, ""), 10) || 0;
}

/** Fallback scrape do perfil público — só contagens agregadas. */
export function extractInstagramHtmlAggregates(html: string): SinalAgregado {
  const pubs = html.match(/<span>([\d.\s]+)<\/span>\s*publica/i);
  const segs = html.match(/<span>([\d.\s]+(?:\s*mil)?)<\/span>\s*seguidores/i);
  const last = html.match(/datetime="([^"]+)"/);

  const metricas = stripPersonFields({
    media_count: pubs ? parsePtCount(pubs[1]) : null,
    followers_count: segs ? parsePtCount(segs[1]) : null,
    last_post_date: last ? last[1] : null,
  });

  return {
    fonte: "instagram_scrape",
    coletado_em: new Date().toISOString(),
    metricas,
  };
}
