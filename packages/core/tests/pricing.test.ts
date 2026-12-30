import { describe, expect, it } from "vitest";
import {
  CREDIT_PACKAGES,
  EXPORT_CREDITS,
  LEVEL_CREDITS,
  PESSOA_NATURAL_CREDITS,
  REPORT_CREDITS,
  priceInReais,
} from "../src/pricing.js";

describe("pricing", () => {
  it("pacotes e níveis configurados", () => {
    expect(CREDIT_PACKAGES.inicial).toEqual({
      id: "inicial",
      priceReais: 49,
      credits: 500,
    });
    expect(CREDIT_PACKAGES.profissional.credits).toBe(1800);
    expect(CREDIT_PACKAGES.equipe.priceReais).toBe(399);
    expect(CREDIT_PACKAGES.industria.credits).toBe(16000);
    expect(LEVEL_CREDITS.essencial).toBe(1);
    expect(LEVEL_CREDITS.completo).toBe(3);
    expect(LEVEL_CREDITS.vertical).toBe(8);
    expect(PESSOA_NATURAL_CREDITS).toBe(1);
    expect(REPORT_CREDITS).toBe(490);
    expect(EXPORT_CREDITS).toBe(50);
  });

  it("priceInReais proporcional ao pacote", () => {
    expect(priceInReais(500, "inicial")).toBe(49);
    expect(priceInReais(100, "inicial")).toBe(9.8);
  });
});