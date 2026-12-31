import { arredondar, POPULACAO_MINIMA } from "@infotech/mercado";
import type { Mercado } from "./busca";
import { curto, numero, reaisInteiros } from "./formato";

export type Dado = { rotulo: string; valor: string; nota?: string };

const mes = (versao: string) => {
  const [ano, m] = versao.split("-");
  return `${["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"][Number(m) - 1]} de ${ano}`;
};
export const mesPorExtenso = mes;

const dinheiro = (v: number) => (v >= 1e4 ? `R$ ${curto(arredondar(v))}` : reaisInteiros(arredondar(v)));
const peso = (kg: number) => (kg >= 1000 ? `${curto(arredondar(kg / 1000))} toneladas` : `${numero(arredondar(kg))} kg`);
const pct = (x: number) => {
  const v = x * 100;
  return `${v >= 10 ? Math.round(v) : v >= 1 ? v.toFixed(1).replace(".", ",") : v >= 0.01 ? v.toFixed(2).replace(".", ",") : "menos de 0,01"}%`;
};

/** Os números da área em texto pronto. Painel, PDF e consultor mostram exatamente os mesmos. */
export function descreverMercado(m: Mercado): Dado[] {
  const dados: Dado[] = [
    { rotulo: "Moradores", valor: numero(arredondar(m.populacao)), nota: "Censo 2022, ajustado para a estimativa de 2026" },
    { rotulo: "Renda por pessoa", valor: m.renda ? `${reaisInteiros(arredondar(m.renda))} por mês` : "Sem informação", nota: "Censo 2022, em valores da época" },
  ];
  const { categoria: k } = m;
  if (!k) return dados;
  if (m.consumo?.meio) {
    dados.push({
      rotulo: `Consumo de ${k.nome.toLowerCase()}`,
      valor: `${dinheiro(m.consumo.baixo)} a ${dinheiro(m.consumo.alto)} por mês`,
      nota: "Gasto das famílias que moram na área. É uma estimativa, por isso vem em faixa",
    });
  }
  if (m.quilos) dados.push({ rotulo: "Em quantidade", valor: `cerca de ${peso(m.quilos)} por mês`, nota: "Compra para casa, com o consumo por pessoa de 2017-2018" });
  if (m.concorrentes !== null && k.concorrentes.length) {
    dados.push({
      rotulo: "Concorrentes",
      valor: numero(m.concorrentes + (m.concorrentesMei ?? 0)),
      nota: `${numero(m.concorrentes)} empresas e ${numero(m.concorrentesMei ?? 0)} MEI que vendem ao consumidor`,
    });
    dados.push({
      rotulo: "Parte de uma empresa nova",
      valor: !m.participacao
        ? "Área pequena demais para dizer"
        : m.participacao.baixo === m.participacao.alto
          ? pct(m.participacao.alto)
          : `${pct(m.participacao.baixo)} a ${pct(m.participacao.alto)}`,
      nota: m.participacao
        ? "Se o mercado se dividisse por igual. Serve de ponto de partida, não de previsão"
        : `Só calculamos em áreas com pelo menos ${numero(POPULACAO_MINIMA)} moradores`,
    });
  }
  return dados;
}

