import { describe, expect, it } from "vitest";
import { calculateDv, validateCnpj } from "../src/cnpj.js";

describe("CNPJ alfanumérico (IN RFB 2.229/2024)", () => {
  it("exemplo oficial 12.ABC.345/01DE-35", () => {
    const base = "12ABC34501DE";
    expect(calculateDv(base, 1)).toBe(3);
    expect(calculateDv(`${base}3`, 2)).toBe(5);
    expect(validateCnpj("12.ABC.345/01DE-35")).toBe(true);
    expect(validateCnpj(`${base}35`)).toBe(true);
  });

  it("rejeita DV incorreto", () => {
    expect(validateCnpj("12ABC34501DE99")).toBe(false);
  });
});