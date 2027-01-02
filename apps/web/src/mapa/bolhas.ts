/** Distância mínima entre duas bolhas, em pixels: cabe a maior delas e, embaixo, o nome. */
export const PASSO_X = 88;
export const PASSO_Y = 82;

type ComTamanho = { n: number | null; escolhida?: boolean };

/**
 * Junta o que ficaria um em cima do outro na tela. Vai da maior para a menor: as pequenas entram na vizinha grande, que
 * dá o nome e o lugar (é a primeira do grupo). A escolhida fica sempre sozinha, para continuar à vista.
 */
export function juntarProximas<T extends ComTamanho>(bolhas: readonly T[], naTela: (b: T) => { x: number; y: number }): T[][] {
  const grupos: Array<{ x: number; y: number; g: T[] }> = [];
  for (const b of [...bolhas].sort((a, z) => (z.n ?? 0) - (a.n ?? 0))) {
    const { x, y } = naTela(b);
    const perto = b.escolhida
      ? undefined
      : grupos.find((o) => !o.g[0]!.escolhida && Math.hypot((o.x - x) / PASSO_X, (o.y - y) / PASSO_Y) < 1);
    if (perto) perto.g.push(b);
    else grupos.push({ x, y, g: [b] });
  }
  return grupos.map(({ g }) => g);
}
