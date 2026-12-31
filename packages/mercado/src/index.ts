import type { Consumo } from "@infotech/core";

export type Faixa = { baixo: number; meio: number; alto: number };

/** Nem a conta mais precisa sai mais estreita que isto: há erros que a pesquisa não mede. */
export const MARGEM_MINIMA = 0.2;
/** Abaixo disto a participação não é escrita em número: um concorrente a mais muda tudo. */
export const POPULACAO_MINIMA = 5000;
/** 80% dos resultados possíveis ficam a até 1,28 desvio da média. */
const Z80 = 1.28;

/**
 * Consumo mensal, em reais, das famílias de uma área: famílias por classe de renda × gasto médio da
 * classe na POF 2024-2025 da UF × IPCA. A faixa junta o erro da pesquisa e o erro medido da renda
 * estimada por setor (`margemRenda`), com um mínimo de 20%.
 */
export function consumoMensal(
  consumo: Consumo,
  uf: string,
  categoria: number,
  familias: readonly number[],
  margemRenda: number,
): Faixa {
  const { coef, cv } = consumo.ufs[uf]!;
  const ipca = consumo.ipca[categoria]!;
  let meio = 0;
  let variancia = 0;
  familias.forEach((f, k) => {
    const gasto = f * coef[categoria]![k]! * ipca;
    meio += gasto;
    variancia += (gasto * cv[categoria]![k]!) ** 2;
  });
  if (!meio) return { baixo: 0, meio: 0, alto: 0 };
  const margem = Math.max(MARGEM_MINIMA, Math.hypot((Z80 * Math.sqrt(variancia)) / meio, margemRenda));
  return { baixo: meio * Math.max(0, 1 - margem), meio, alto: meio * (1 + margem) };
}

/** Soma faixas de áreas diferentes. Os erros andam juntos, então as pontas também se somam. */
export function somarFaixas(faixas: Faixa[]): Faixa {
  return faixas.reduce(
    (s, f) => ({ baixo: s.baixo + f.baixo, meio: s.meio + f.meio, alto: s.alto + f.alto }),
    { baixo: 0, meio: 0, alto: 0 },
  );
}

/** Quilos por mês comprados para comer em casa, com o consumo por pessoa da POF 2017-2018. Só alimentos. */
export function quilosPorMes(
  consumo: Consumo,
  uf: string,
  categoria: string,
  familias: readonly number[],
): number | null {
  const kg = consumo.kg[categoria];
  const porPessoa = kg?.uf[uf];
  if (!kg || !porPessoa) return null;
  const { moradores } = consumo.ufs[uf]!;
  return familias.reduce((s, f, k) => s + (f * moradores * porPessoa * (kg.classe[k] ?? 1)) / 12, 0);
}

/**
 * Parte do mercado que caberia a uma empresa nova se tudo se dividisse por igual. O piso conta todos os
 * concorrentes, inclusive MEI; o teto, só os que não são MEI. Null quando a área é pequena demais.
 */
export function participacao(
  populacao: number,
  concorrentes: number,
  concorrentesMei: number,
): { baixo: number; alto: number } | null {
  if (populacao < POPULACAO_MINIMA) return null;
  return { baixo: 1 / (concorrentes + concorrentesMei + 1), alto: 1 / (concorrentes + 1) };
}

/** Arredonda para o que a precisão da conta permite dizer: dois algarismos significativos. */
export function arredondar(valor: number): number {
  if (!valor) return 0;
  const casa = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(valor))) - 1);
  return Math.round(valor / casa) * casa;
}
