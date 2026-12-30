import { describe, expect, it } from "vitest";
import { isMeiActive } from "../src/mei.js";

describe("isMeiActive", () => {
  it("MEI 03621162 com exclusão futura em 20261119", () => {
    expect(
      isMeiActive(
        { opcao_mei: "S", data_exclusao_mei: "20261231" },
        "20261119",
      ),
    ).toBe(true);
  });

  it("não é MEI quando opcao diferente de S", () => {
    expect(
      isMeiActive(
        { opcao_mei: "N", data_exclusao_mei: "00000000" },
        "20261119",
      ),
    ).toBe(false);
  });

  it("exclusão já passou", () => {
    expect(
      isMeiActive(
        { opcao_mei: "S", data_exclusao_mei: "20260101" },
        "20261119",
      ),
    ).toBe(false);
  });
});