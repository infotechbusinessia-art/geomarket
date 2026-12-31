import { describe, expect, it } from "vitest";
import { gerarCsv, gerarXlsx } from "../src/index.js";

describe("planilhas de entrega", () => {
  it("CSV abre no Excel em português e não executa fórmulas", () => {
    const csv = gerarCsv(["Nome", "Obs"], [["PADARIA; DO ZÉ", '=HYPERLINK("x")'], ['A "B"', null]]);
    expect(csv.startsWith("\uFEFFNome;Obs\r\n")).toBe(true);
    expect(csv).toContain(`"PADARIA; DO ZÉ";"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"A ""B""";\r\n');
  });

  it("XLSX é um ZIP com as partes que o Excel exige", () => {
    const bytes = gerarXlsx("Empresas", ["CNPJ", "Nome"], [["00", "A & <B>"]]);
    const texto = new TextDecoder("latin1").decode(bytes);
    expect(texto.startsWith("PK\u0003\u0004")).toBe(true);
    for (const parte of ["[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]) {
      expect(texto).toContain(parte);
    }
    expect(texto).toContain("A &amp; &lt;B&gt;");
  });
});
