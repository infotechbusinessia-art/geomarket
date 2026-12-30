export interface EstimateConsumoInput {
  populacao: number;
  rendaMedia: number;
  coefKgPerCapita: number;
  coefReaisPerCapita: number;
}

export interface EstimateConsumoResult {
  kgAno: number;
  reaisAno: number;
  faixaBaixa: number;
  faixaAlta: number;
}

const BAND = 0.2;

/**
 * Estimativa simples de consumo de mercado com faixa de ±20% sobre o valor em reais.
 */
export function estimateConsumo(
  input: EstimateConsumoInput,
): EstimateConsumoResult {
  const { populacao, rendaMedia, coefKgPerCapita, coefReaisPerCapita } = input;
  const kgAno = populacao * coefKgPerCapita;
  const reaisAno = populacao * rendaMedia * coefReaisPerCapita;
  return {
    kgAno,
    reaisAno,
    faixaBaixa: reaisAno * (1 - BAND),
    faixaAlta: reaisAno * (1 + BAND),
  };
}