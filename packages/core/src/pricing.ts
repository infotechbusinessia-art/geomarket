import type { CreditPackage, Nivel, PacoteId } from "./types.js";

export const CREDIT_PACKAGES: Record<PacoteId, CreditPackage> = {
  inicial: { id: "inicial", priceReais: 49, credits: 500 },
  profissional: { id: "profissional", priceReais: 149, credits: 1800 },
  equipe: { id: "equipe", priceReais: 399, credits: 5500 },
  industria: { id: "industria", priceReais: 999, credits: 16000 },
};

export const LEVEL_CREDITS: Record<Nivel, number> = {
  essencial: 1,
  completo: 3,
  vertical: 8,
};

/** Créditos fixos por tipo de operação */
export const PESSOA_NATURAL_CREDITS = 1;
export const REPORT_CREDITS = 490;
export const EXPORT_CREDITS = 50;

/** Créditos de boas-vindas da versão de teste */
export const CREDITOS_BONUS = 25;

export const MAX_EMPRESAS_POR_COMPRA = 200;

/**
 * Preço em reais para uma quantidade de créditos usando a tarifa do pacote.
 */
export function priceInReais(credits: number, packageId: PacoteId): number {
  const pkg = CREDIT_PACKAGES[packageId];
  const unit = pkg.priceReais / pkg.credits;
  const total = credits * unit;
  return Math.round(total * 100) / 100;
}
