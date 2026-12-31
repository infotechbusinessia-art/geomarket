import type { Consumo } from "@infotech/core";
import { describe, expect, it } from "vitest";
import { arredondar, consumoMensal, participacao, quilosPorMes, somarFaixas } from "../src/index.js";

const consumo: Consumo = {
  precos_de: "2025-05",
  corrigido_ate: "2026-11",
  limites: [],
  classes: [],
  ipca: [1.1, 1],
  kg: { arroz: { uf: { SP: 24 }, classe: [0.5, 1, 1, 1, 1, 1, 2] } },
  ufs: {
    SP: {
      coef: [
        [10, 20, 30, 40, 50, 60, 70],
        [1, 1, 1, 1, 1, 1, 1],
      ],
      cv: [Array(7).fill(0.05), Array(7).fill(0.5)],
      moradores: 2.5,
    },
  },
};

describe("consumo", () => {
  it("soma o gasto de cada classe com o IPCA e aplica a faixa mínima", () => {
    const f = consumoMensal(consumo, "SP", 0, [100, 0, 10, 0, 0, 0, 0], 0.1);
    expect(f.meio).toBeCloseTo((100 * 10 + 10 * 30) * 1.1);
    expect(f.baixo).toBeCloseTo(f.meio * 0.8);
    expect(f.alto).toBeCloseTo(f.meio * 1.2);
  });

  it("alarga a faixa quando a pesquisa é imprecisa, sem ficar negativa", () => {
    const f = consumoMensal(consumo, "SP", 1, [100, 0, 0, 0, 0, 0, 0], 0.1);
    expect(f.alto / f.meio - 1).toBeCloseTo(Math.hypot(0.64, 0.1));
    expect(f.baixo).toBeGreaterThanOrEqual(0);
  });

  it("área sem famílias não consome nada", () => {
    expect(consumoMensal(consumo, "SP", 0, Array(7).fill(0), 0.1).alto).toBe(0);
    expect(somarFaixas([]).meio).toBe(0);
  });

  it("calcula quilos só para alimentos com dado da UF", () => {
    expect(quilosPorMes(consumo, "SP", "arroz", [10, 0, 0, 0, 0, 0, 1])).toBeCloseTo((10 * 2.5 * 24 * 0.5 + 2.5 * 24 * 2) / 12);
    expect(quilosPorMes(consumo, "SP", "cerveja", [1])).toBeNull();
  });
});

describe("participação", () => {
  it("vai do piso com MEI ao teto sem MEI", () => {
    expect(participacao(20_000, 4, 5)).toEqual({ baixo: 0.1, alto: 0.2 });
  });
  it("não escreve número em área pequena", () => {
    expect(participacao(4_999, 0, 0)).toBeNull();
  });
});

it("arredonda para dois algarismos", () => {
  expect([arredondar(1_234_567), arredondar(87), arredondar(4.4), arredondar(0)]).toEqual([1_200_000, 87, 4, 0]);
});
