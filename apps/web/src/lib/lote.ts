import { B, compactar, descompactar, LEVEL_CREDITS, type Nivel } from "@infotech/core";
import { temVertical, type Achados } from "./busca";

export const NIVEIS: Array<{ id: Nivel; nome: string; resumo: string }> = [
  { id: "essencial", nome: "Essencial", resumo: "CNPJ, nome, telefone, e-mail, endereço, porte, local no mapa e pontuação" },
  { id: "completo", nome: "Completo", resumo: "Essencial mais site, redes, WhatsApp e horário" },
  { id: "vertical", nome: "Vertical", resumo: "Completo mais cozinha, cardápio, nota e avaliações" },
];

export type Selecao = { linhas: number[]; creditos: Record<Nivel, number>; comSite: number; comVertical: number; pulados: number };

/**
 * As `quantas` melhores empresas que ainda não são do cliente, com o preço em cada nível. A regra é a mesma do
 * servidor: o nível maior só é cobrado da empresa que tem os dados dele. Com `so`, conta apenas as linhas escolhidas.
 */
export function selecionar(a: Achados, quantas: number, fora: ReadonlyArray<ReadonlySet<number>>, so?: ReadonlySet<number>): Selecao {
  const linhas: number[] = [];
  const s: Selecao = { linhas, creditos: { essencial: 0, completo: 0, vertical: 0 }, comSite: 0, comVertical: 0, pulados: 0 };
  for (let k = 0; k < a.total && linhas.length < quantas; k++) {
    const { seg } = a.grupos[a.g[k]!]!;
    const i = a.i[k]!;
    const linha = seg.linha + i;
    if (so && !so.has(linha)) continue;
    if (fora.some((f) => f.has(linha))) {
      s.pulados++;
      continue;
    }
    linhas.push(linha);
    const site = Boolean(seg.b[i]! & B.site);
    const vertical = temVertical(seg, i);
    if (site) s.comSite++;
    if (vertical) s.comVertical++;
    s.creditos.essencial += LEVEL_CREDITS.essencial;
    s.creditos.completo += site ? LEVEL_CREDITS.completo : LEVEL_CREDITS.essencial;
    s.creditos.vertical += vertical ? LEVEL_CREDITS.vertical : site ? LEVEL_CREDITS.completo : LEVEL_CREDITS.essencial;
  }
  linhas.sort((x, y) => x - y);
  return s;
}

export type Lote = {
  id: string;
  uf: string;
  nome: string;
  /** Endereço da busca que gerou o lote, para voltar a ela. */
  busca: string;
  nivel: Nivel;
  linhas: string;
  qtd: number;
  creditos: number;
};

export const montarLote = (dados: Omit<Lote, "id" | "linhas" | "qtd">, linhas: readonly number[]): Lote => ({
  ...dados,
  id: crypto.randomUUID(),
  linhas: compactar(linhas),
  qtd: linhas.length,
});

export const linhasDoLote = (l: Lote): number[] => descompactar(l.linhas);
