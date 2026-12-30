import { describe, expect, it } from "vitest";
import { estimateConsumo } from "../src/estimate.js";

describe("estimateConsumo", () => {
  it("calcula kg, reais e faixa ±20%", () => {
    const r = estimateConsumo({
      populacao: 100_000,
      rendaMedia: 2_000,
      coefKgPerCapita: 1.5,
      coefReaisPerCapita: 0.0001,
    });
    expect(r.kgAno).toBe(150_000);
    expect(r.reaisAno).toBe(20_000);
    expect(r.faixaBaixa).toBe(16_000);
    expect(r.faixaAlta).toBe(24_000);
  });
});