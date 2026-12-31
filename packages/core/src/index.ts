export { validateCnpj, calculateDv, cleanCnpj } from "./cnpj.js";
export {
  CREDIT_PACKAGES,
  LEVEL_CREDITS,
  PESSOA_NATURAL_CREDITS,
  REPORT_CREDITS,
  EXPORT_CREDITS,
  CREDITOS_BONUS,
  MAX_EMPRESAS_POR_COMPRA,
  priceInReais,
} from "./pricing.js";
export { deriveLeadKey, encryptSegment, decryptSegment, utf8ToBytes, bytesToUtf8 } from "./crypto.js";
export { isMeiActive } from "./mei.js";
export {
  QUOTA_PREFIX,
  GEOMARKET_AI_FRAC,
  ACCOUNT_AI_SOFT_LIMIT,
  SERVICE_FRAC,
  FREE_DAILY,
  geomarketCap,
  decideAiGate,
  decideServiceGate,
  assertGeomarketName,
} from "./quotas.js";
export type { QuotaResource, AiGateDecision } from "./quotas.js";
export type {
  Nivel,
  PacoteId,
  CreditPackage,
  LeadVitrine,
  SimplesMeiFields,
} from "./types.js";
export { gerarCsv, gerarXlsx } from "./planilha.js";
export type { Celula } from "./planilha.js";
export {
  atividadesPorCidade,
  cidadesPorSetor,
  interpretar,
  nomeDoSetor,
  normalizar,
  opcoesDeSetor,
  pertenceAoSetor,
  setoresPorCidade,
  somar,
} from "./contagens.js";
export type { Contagens, LinhaContagem, OpcaoSetor, Posicao, Total } from "./contagens.js";
