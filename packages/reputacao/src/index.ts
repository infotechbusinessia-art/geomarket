export { loadConfigFromEnv, DEFAULT_SCRAPERS } from "./config.js";
export type { ReputacaoConfig } from "./config.js";
export { SourceGuard, stripPersonFields } from "./guards.js";
export {
  parseConsumidorGovCsv,
  sinalFromConsumidorGov,
  matchByCnpjOrRazao,
} from "./extractors/consumidor_gov.js";
export { extractGoogleMapsAggregates } from "./extractors/google_maps.js";
export { extractReclameAquiAggregates } from "./extractors/reclame_aqui.js";
export { extractInstagramHtmlAggregates } from "./extractors/instagram_html.js";
export {
  extractSiteSignals,
  buildWorkersAiTonePrompt,
} from "./extractors/site_tone.js";
export { createInstagramGraphConnector } from "./connectors/instagram_graph.js";
export { computeReputationScore } from "./score.js";
export { prioridadeReputacao, ordenarFila } from "./queue.js";
export type {
  FonteReputacao,
  SinalAgregado,
  NotaReputacao,
  ScraperConfig,
  FetchResult,
} from "./types.js";
