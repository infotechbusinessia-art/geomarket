import { A, B, E, NENHUM, type Segmento } from "@infotech/core";
import type { Achados } from "./busca";

/** O que dá para dizer de uma empresa só com o arquivo público, que é anônimo. */

export type FaixaDaNota = "excelente" | "boa" | "regular" | "fraca";
export const NOME_DA_FAIXA: Record<FaixaDaNota, string> = { excelente: "Excelente", boa: "Boa", regular: "Regular", fraca: "Fraca" };
export const faixaDaNota = (n: number): FaixaDaNota => (n >= 80 ? "excelente" : n >= 60 ? "boa" : n >= 40 ? "regular" : "fraca");

export type Fator = { nome: string; detalhe: string; pontos: number; maximo: number };

/**
 * Os pontos que formam a pontuação, com os mesmos pesos de `SCORE` em src/geomarket/pacotes.py. O número de unidades
 * não está no arquivo público: ele é o que falta para a soma bater com a pontuação publicada.
 */
export function fatoresDaNota(s: Segmento, i: number, hoje: number): Fator[] {
  const a = s.a[i]!;
  const b = s.b[i]!;
  const e = s.e[i]!;
  const nota = s.score[i]!;
  const pn = Boolean(a & A.pessoaNatural);
  const nivel = a >> 5;
  const meses = s.ab[i]! ? hoje - s.ab[i]! : 0;
  const porte = a & A.porte;
  const fatores: Fator[] = [
    !(b & B.telefone)
      ? { nome: "Telefone", detalhe: "Não informado", pontos: 0, maximo: 25 }
      : b & B.telefoneContador
        ? { nome: "Telefone", detalhe: "Parece ser do contador", pontos: 8, maximo: 25 }
        : { nome: "Telefone", detalhe: "Próprio da empresa", pontos: 25, maximo: 25 },
    !(b & B.email)
      ? { nome: "E-mail", detalhe: "Não informado", pontos: 0, maximo: 18 }
      : b & B.emailContador
        ? { nome: "E-mail", detalhe: "Parece ser do contador", pontos: 4, maximo: 18 }
        : b & B.emailProprio
          ? { nome: "E-mail", detalhe: "Com o domínio da empresa", pontos: 18, maximo: 18 }
          : { nome: "E-mail", detalhe: "De provedor comum", pontos: 10, maximo: 18 },
    {
      nome: "Endereço no mapa",
      detalhe:
        [
          "Não localizado",
          "No número certo",
          "Na rua (aproximado): +4 pontos sobre o CEP, só para este nível",
          "Pelo CEP",
          "Só o bairro",
          "Só a cidade",
        ][nivel] ?? "Não localizado",
      pontos: [0, 15, 12, 8, 4][nivel] ?? 0,
      maximo: 15,
    },
    { nome: "Porte", detalhe: PORTE[porte]!, pontos: [5, 5, 9, 12][porte]!, maximo: 12 },
    { nome: "Site no ar", detalhe: b & B.site ? "Encontrado" : "Não encontrado", pontos: b & B.site ? 10 : 0, maximo: 10 },
  ];
  if (e & E.sancao) fatores.push({ nome: "Sanção pública", detalhe: "Consta em lista do governo federal", pontos: -30, maximo: 0 });
  if (e & E.divida) fatores.push({ nome: "Dívida ativa", detalhe: "Consta na lista da PGFN", pontos: -5, maximo: 0 });
  const soma = () => fatores.reduce((t, f) => t + f.pontos, 0);
  if (pn) {
    // Do empresário individual só sai o ano de abertura, então idade e unidades ficam juntas.
    fatores.push({ nome: "Tempo de atividade", detalhe: "Anos aberta e unidades", pontos: Math.max(0, nota - soma()), maximo: 20 });
    return fatores;
  }
  fatores.push({
    nome: "Tempo de atividade",
    detalhe: meses >= 60 ? "Cinco anos ou mais" : meses >= 24 ? "De dois a cinco anos" : meses >= 12 ? "De um a dois anos" : "Menos de um ano",
    pontos: meses >= 60 ? 15 : meses >= 24 ? 10 : meses >= 12 ? 5 : 0,
    maximo: 15,
  });
  const unidades = nota - soma() >= 5 ? 5 : 0;
  fatores.push({ nome: "Mais de uma unidade", detalhe: unidades ? "Tem filiais" : "Unidade única", pontos: unidades, maximo: 5 });
  // Pacotes gerados até novembro de 2026 perdiam os sinais de e-mail e site de quem não tem telefone. A soma continua exata.
  const falta = nota > 0 && nota < 100 ? nota - soma() : 0;
  if (falta) fatores.push({ nome: "E-mail ou site", detalhe: "Contados na pontuação, sem o detalhe neste arquivo", pontos: falta, maximo: falta });
  return fatores;
}

export const PORTE = ["Porte não informado", "Microempresa", "Pequeno porte", "Médio ou grande porte"];

export type Situacao = "achou" | "nao_achou" | "atencao";
export type Frente = { frente: "A" | "B" | "C" | "D"; nome: string; situacao: Situacao; texto: string };

/** O arquivo público só diz o que foi achado: "não achou" e "ainda não verificou" são a mesma coisa aqui, e o texto diz isso. */
export function frentesDe(s: Segmento, i: number): Frente[] {
  const b = s.b[i]!;
  const e = s.e[i]!;
  const nota = e & E.nota;
  const alertas = [e & E.sancao && "sanção pública", e & E.divida && "dívida ativa"].filter(Boolean).join(" e ");
  return [
    {
      frente: "A",
      nome: "Regularidade",
      situacao: alertas ? "atencao" : "nao_achou",
      texto: alertas ? `Consta ${alertas}` : "Nada encontrado ou ainda não verificada",
    },
    {
      frente: "B",
      nome: "Site e redes",
      situacao: b & B.site || e & E.redes ? "achou" : "nao_achou",
      texto: b & B.site ? `Site no ar${e & E.redes ? " e redes sociais" : ""}` : e & E.redes ? "Redes sociais" : "Nada encontrado até agora",
    },
    {
      frente: "C",
      nome: "Cardápio e produtos",
      situacao: e & E.cardapio ? "achou" : "nao_achou",
      texto: e & E.cardapio ? "Cardápio ou lista de produtos" : "Nada encontrado até agora",
    },
    {
      frente: "D",
      nome: "Reputação",
      situacao: nota ? "achou" : "nao_achou",
      texto: nota ? "Nota pública de clientes" : "Nada encontrado até agora",
    },
  ];
}

export type Ordem = "nota" | "novas" | "antigas";
export const ORDENS: Array<[Ordem, string]> = [
  ["nota", "Maior pontuação"],
  ["novas", "Abertas há menos tempo"],
  ["antigas", "Abertas há mais tempo"],
];

/** Posições da busca na ordem pedida. Sem nada a mudar, devolve nulo: a busca já vem da maior nota para a menor. */
export function ordenar(a: Achados, ordem: Ordem): Uint32Array | null {
  if (ordem === "nota") return null;
  // Contagem por mês de abertura: ordena centenas de milhares sem travar e mantém a nota como desempate.
  const mes = (k: number) => a.grupos[a.g[k]!]!.seg.ab[a.i[k]!]!;
  const inicio = new Uint32Array(NENHUM + 2);
  for (let k = 0; k < a.total; k++) inicio[mes(k) + 1]!++;
  if (ordem === "antigas") for (let m = 0; m <= NENHUM; m++) inicio[m + 1]! += inicio[m]!;
  else {
    let antes = 0;
    for (let m = NENHUM; m >= 0; m--) {
      const n = inicio[m + 1]!;
      inicio[m + 1] = antes;
      antes += n;
    }
  }
  const saida = new Uint32Array(a.total);
  for (let k = 0; k < a.total; k++) saida[inicio[mes(k) + (ordem === "antigas" ? 0 : 1)]!++] = k;
  return saida;
}
