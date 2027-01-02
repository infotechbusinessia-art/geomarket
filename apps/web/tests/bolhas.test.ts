import { describe, expect, it } from "vitest";
import { juntarProximas, PASSO_X, PASSO_Y } from "../src/mapa/bolhas";

/** 645 pontos espalhados numa tela, como as cidades de São Paulo no estado inteiro. */
const pontos = Array.from({ length: 645 }, (_, i) => ({ id: i, n: ((i * 7919) % 5000) + 1, x: (i * 137) % 900, y: (i * 263) % 700 }));
const total = (g: Array<{ n: number }>) => g.reduce((s, b) => s + b.n, 0);

describe("bolhas do mapa", () => {
  it("não deixa uma bolha em cima da outra e não perde nenhuma empresa na soma", () => {
    const grupos = juntarProximas(pontos, (b) => b);
    expect(total(grupos.flat())).toBe(total(pontos));
    expect(grupos.length).toBeGreaterThan(20);
    grupos.forEach(([a], i) =>
      grupos.slice(i + 1).forEach(([b]) => expect(Math.hypot((a!.x - b!.x) / PASSO_X, (a!.y - b!.y) / PASSO_Y)).toBeGreaterThanOrEqual(1)),
    );
  });

  it("a maior dá o nome do grupo e a escolhida fica sozinha", () => {
    const [a, b, c] = [{ n: 5, x: 0, y: 0 }, { n: 90, x: 10, y: 0 }, { n: 7, x: 5, y: 5, escolhida: true }];
    expect(juntarProximas([a, b, c], (p) => p)).toEqual([[b, a], [c]]);
  });
});
