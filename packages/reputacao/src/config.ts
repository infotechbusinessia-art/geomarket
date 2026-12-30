import type { FonteReputacao, ScraperConfig } from "./types.js";

const UA =
  "InfoTechBI-GeoMarketBot/0.1 (+https://infotech.example/bot; reputacao@infotech.example)";

/** Scrapers de Google Maps, Reclame Aqui e Instagram DESLIGADOS por padrão. */
export const DEFAULT_SCRAPERS: Record<
  "google_maps_scrape" | "reclame_aqui_scrape" | "instagram_scrape",
  ScraperConfig
> = {
  google_maps_scrape: {
    enabled: false,
    dailyLimit: 50,
    userAgent: UA,
    minDelayMs: 2_000,
    maxDelayMs: 5_000,
  },
  reclame_aqui_scrape: {
    enabled: false,
    dailyLimit: 50,
    userAgent: UA,
    minDelayMs: 2_000,
    maxDelayMs: 5_000,
  },
  instagram_scrape: {
    enabled: false,
    dailyLimit: 30,
    userAgent: UA,
    minDelayMs: 3_000,
    maxDelayMs: 7_000,
  },
};

export function loadConfigFromEnv(env: Record<string, string | undefined> = {}) {
  const scrapers = {
    google_maps_scrape: { ...DEFAULT_SCRAPERS.google_maps_scrape },
    reclame_aqui_scrape: { ...DEFAULT_SCRAPERS.reclame_aqui_scrape },
    instagram_scrape: { ...DEFAULT_SCRAPERS.instagram_scrape },
  };
  if (env.SCRAPE_GOOGLE_MAPS === "true") scrapers.google_maps_scrape.enabled = true;
  if (env.SCRAPE_RECLAME_AQUI === "true") scrapers.reclame_aqui_scrape.enabled = true;
  if (env.SCRAPE_INSTAGRAM === "true") scrapers.instagram_scrape.enabled = true;

  return {
    scrapers,
    instagramGraphToken: env.INSTAGRAM_GRAPH_TOKEN ?? "",
    workersAiEnabled: env.WORKERS_AI !== "false",
    cicloDias: 30,
    userAgent: UA,
    fontesAtivas: {
      consumidor_gov: true,
      instagram_graph: Boolean(env.INSTAGRAM_GRAPH_TOKEN),
      site_proprio: true,
      google_maps_scrape: scrapers.google_maps_scrape.enabled,
      reclame_aqui_scrape: scrapers.reclame_aqui_scrape.enabled,
      instagram_scrape: scrapers.instagram_scrape.enabled,
    } satisfies Record<FonteReputacao, boolean>,
  };
}

export type ReputacaoConfig = ReturnType<typeof loadConfigFromEnv>;
