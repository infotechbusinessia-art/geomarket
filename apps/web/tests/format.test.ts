import { describe, expect, it } from "vitest";
import { formatCredits } from "../src/lib/format";

describe("formatCredits", () => {
  it("formata inteiros em pt-BR com separador de milhar", () => {
    expect(formatCredits(25)).toBe("25");
    expect(formatCredits(1800)).toBe("1.800");
    expect(formatCredits(16000)).toBe("16.000");
  });

  it("arredonda valores fracionários", () => {
    expect(formatCredits(12.6)).toBe("13");
  });
});