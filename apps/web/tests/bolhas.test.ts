import { describe, expect, it } from "vitest";
import { juntarProximas, PASSO } from "../src/mapa/bolhas";

/** 645 pontos espalhados numa tela, como as cidades de São Paulo no estado inteiro. */
const pontos = Array.from({ length: 645 }, (_, i) => ({ id: i, n: ((i * 7919) % 5000) + 1, x: (i * 137) % 900, y: (i * 263) % 700 }));
const total = (g: Array<{ n: number }>) => g.reduce((s, b) => s + b.n, 0);
const longe = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) / PASSO.x, (a.y - b.y) / PASSO.y);
const ponto = (p: { x: number; y: number }) => ({ x: p.x, y: p.y });
const nome = () => "Campinas";

describe("bolhas do mapa", () => {
  const grupos = juntarProximas(pontos, ponto, nome);
  const donos = grupos.map(({ g }) => g[0]!);

  it("não deixa uma bolha em cima da outra e não perde nenhuma empresa na soma", () => {
    expect(total(grupos.flatMap(({ g }) => g))).toBe(total(pontos));
    expect(grupos.length).toBeGreaterThan(50);
    expect(donos.every((a, i) => donos.slice(i + 1).every((b) => longe(a, b) >= 1))).toBe(true);
  });

  it("toda bolha tem o nome à vista e a maior cidade tem a sua", () => {
    expect(grupos.every(({ lugar }) => lugar !== null)).toBe(true);
    expect(donos).toContain([...pontos].sort((a, b) => b.n - a.n)[0]);
  });

  it("cada cidade soma na bolha mais próxima, não na maior", () => {
    const certas = grupos.every(({ g: [dono, ...resto] }) => resto.every((b) => donos.every((outro) => longe(dono!, b) <= longe(outro, b) + 1e-9)));
    expect(certas).toBe(true);
  });

  it("a maior dá o nome do grupo e a escolhida fica sozinha", () => {
    const [a, b, c] = [{ n: 5, x: 190, y: 0 }, { n: 90, x: 200, y: 0 }, { n: 7, x: 5, y: 5, escolhida: true }];
    expect(juntarProximas([a, b, c], ponto, nome).map(({ g }) => g)).toEqual([[c], [b, a]]);
  });

  it("não cobre um lugar já ocupado", () => {
    const [a, b] = [{ n: 90, x: 0, y: 0 }, { n: 5, x: 120, y: 0 }];
    expect(juntarProximas([a, b], ponto, nome, { fixas: [{ x: 0, y: 0 }] }).map(({ g }) => g)).toEqual([[b, a]]);
  });

  it("escreve o nome embaixo, ou ao lado quando passaria da borda ou de outra bolha", () => {
    const lugares = (...ps: Array<[number, number]>) => juntarProximas(ps.map(([x, y], i) => ({ x, y, n: 9 - i })), ponto, nome, { largura: 300 }).map(({ lugar }) => lugar);
    expect(lugares([150, 100])).toEqual(["baixo"]);
    expect(lugares([26, 100])).toEqual(["direita"]);
    expect(lugares([150, 100], [150, 42])).toEqual(["baixo", "cima"]);
  });
});
