import { deBase64 } from "@infotech/core";
import { atual, brasil } from "./pacote";

export async function tamanhoDaUf(uf: string): Promise<number> {
  return (await brasil()).ufs[uf]!.n * 4;
}

/** Linhas da UF cujas etiquetas estão na lista do cliente. O arquivo da UF tem quatro bytes por empresa. */
export async function acharNaUf(uf: string, etiquetasBase64: string, aoAndar: (feito: number) => void): Promise<number[]> {
  const [{ dados }, br] = await Promise.all([atual(), brasil()]);
  const minhas = new Set(new Uint32Array(deBase64(etiquetasBase64).slice().buffer));
  const total = br.ufs[uf]!.n;
  const porArquivo = br.bloco_etiquetas / 4;
  const linhas: number[] = [];
  for (let inicio = 0; inicio < total; inicio += porArquivo) {
    const r = await fetch(`${dados}/t/${uf}/${inicio / porArquivo}.bin`);
    if (!r.ok) throw new Error(`etiquetas ${uf}: ${r.status}`);
    const bloco = new Uint32Array(await r.arrayBuffer());
    for (let i = 0; i < bloco.length; i++) if (minhas.has(bloco[i]!)) linhas.push(inicio + i);
    aoAndar(Math.min(1, (inicio + porArquivo) / total));
  }
  return linhas;
}
