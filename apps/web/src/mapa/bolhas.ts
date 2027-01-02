/** Espaço de cada bolha na tela e largura média de uma letra do nome, em pixels. */
export type Passo = { x: number; y: number; letra: number };
export const PASSO: Passo = { x: 52, y: 56, letra: 6 };
/** Numa tela estreita as bolhas e os nomes são um pouco menores, para caberem mais cidades. */
export const PASSO_ESTREITO: Passo = { x: 44, y: 46, letra: 5.4 };

type NaTela = { x: number; y: number };
type ComTamanho = { n: number | null; escolhida?: boolean };
export type Caixa = [x0: number, y0: number, x1: number, y1: number];
/** De que lado da bolha o nome cabe; `null` é sem lugar, e ele só aparece ao apontar. */
export type LugarDoNome = "baixo" | "cima" | "direita" | "esquerda" | null;
export type Grupo<T> = { g: T[]; lugar: LugarDoNome };

const ALTURA_DO_NOME = 15;
export const LARGURA_DO_NOME = 156;
const LUGARES = ["baixo", "cima", "direita", "esquerda"] as const;

const bate = (a: Caixa, b: Caixa) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

function caixaDoNome({ x, y }: NaTela, lado: number, largura: number, lugar: Exclude<LugarDoNome, null>): Caixa {
  const ladeado = lugar === "direita" || lugar === "esquerda";
  const x0 = !ladeado ? x - largura / 2 : lugar === "direita" ? x + lado / 2 + 3 : x - lado / 2 - 3 - largura;
  const y0 = ladeado ? y - ALTURA_DO_NOME / 2 : lugar === "baixo" ? y + lado / 2 : y - lado / 2 - ALTURA_DO_NOME;
  return [x0, y0, x0 + largura, y0 + ALTURA_DO_NOME];
}

/**
 * Junta só o que ficaria um em cima do outro na tela, contando o nome escrito junto da bolha. As maiores marcam os
 * lugares primeiro, e por isso sempre têm nome; cada uma das que não couberam soma na bolha mais próxima, para o número
 * ficar na região certa. A primeira do grupo dá o nome e o lugar. A escolhida fica sempre sozinha.
 */
export function juntarProximas<T extends ComTamanho>(
  bolhas: readonly T[],
  naTela: (b: T) => NaTela,
  nome: (b: T) => string,
  { passo = PASSO, fixas = [], largura = Infinity }: { passo?: Passo; /** Lugares já ocupados por outra coisa. */ fixas?: readonly NaTela[]; /** Largura do mapa: o nome evita passar da borda. */ largura?: number } = {},
): Array<Grupo<T>> {
  const longe = (a: NaTela, b: NaTela) => Math.hypot((a.x - b.x) / passo.x, (a.y - b.y) / passo.y);
  const lado = passo.x - 4;
  // Um pouco menor que o círculo: o canto da caixa dele é vazio.
  const circulo = ({ x, y }: NaTela): Caixa => [x - lado * 0.42, y - lado * 0.46, x + lado * 0.42, y + lado * 0.46];
  const circulos = fixas.map(circulo);
  const nomes: Caixa[] = fixas.map((f) => caixaDoNome(f, lado, 24, "baixo"));
  const ordem = bolhas
    .map((b) => ({ b, ...naTela(b) }))
    .sort((a, z) => Number(z.b.escolhida ?? false) - Number(a.b.escolhida ?? false) || (z.b.n ?? 0) - (a.b.n ?? 0));
  const grupos: Array<NaTela & Grupo<T>> = [];
  const sobras: typeof ordem = [];
  for (const o of ordem) {
    const livre = !grupos.some((g) => longe(g, o) < 1) && !fixas.some((f) => longe(f, o) < 1) && !nomes.some((c) => bate(c, circulo(o)));
    if (!livre && !o.b.escolhida) {
      sobras.push(o);
      continue;
    }
    // Conta com o " +99" que entra se outras somarem aqui.
    const w = Math.min(LARGURA_DO_NOME, (nome(o.b).length + 4) * passo.letra);
    const cabem = LUGARES.map((lugar) => ({ lugar, caixa: caixaDoNome(o, lado, w, lugar) })).filter(
      ({ caixa }) => !circulos.some((c) => bate(c, caixa)) && !nomes.some((c) => bate(c, caixa)),
    );
    // Fora da tela tanto faz; à vista, nome cortado na borda não serve.
    const aVista = o.x > 0 && o.x < largura;
    const melhor = aVista ? cabem.find(({ caixa }) => caixa[0] >= 0 && caixa[2] <= largura) : cabem[0];
    if (!melhor && !o.b.escolhida) {
      sobras.push(o);
      continue;
    }
    grupos.push({ x: o.x, y: o.y, g: [o.b], lugar: melhor?.lugar ?? null });
    circulos.push(circulo(o));
    if (melhor) nomes.push(melhor.caixa);
  }
  const abertos = grupos.filter(({ g }) => !g[0]!.escolhida);
  for (const o of sobras) {
    let perto: (typeof grupos)[number] | null = null;
    for (const g of abertos) if (longe(g, o) < (perto ? longe(perto, o) : 4)) perto = g;
    if (perto) perto.g.push(o.b);
    else {
      // Só havia a escolhida ou um lugar ocupado por perto: melhor encostar do que somar numa região distante.
      const novo = { x: o.x, y: o.y, g: [o.b], lugar: null };
      grupos.push(novo);
      abertos.push(novo);
    }
  }
  return grupos.map(({ g, lugar }) => ({ g, lugar }));
}
