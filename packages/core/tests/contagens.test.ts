import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cidadesPorSetor, interpretar, somar, type Contagens } from "../src/index.js";

const c: Contagens = JSON.parse(
  readFileSync(new URL("../../../apps/web/public/dados/contagens.json", import.meta.url), "utf8"),
);

describe("contagens da base real", () => {
  it("bate com os totais validados da amostra de SP", () => {
    expect(somar(c)).toMatchObject({ pj: 2088, ei: 573, mei: 104 });
    expect(somar(c, null, "56")).toMatchObject({ pj: 232, ei: 179 });
    expect(cidadesPorSetor(c, "56")[0]!.nome).toBe("São Paulo");
  });

  it.each([
    ["Quantos restaurantes tem em Campinas?", "6291", "5611201"],
    ["quero vender para padarias em são josé do rio preto", "7097", "4721102"],
    ["bares na capital São Paulo", "7107", "5611204"],
    ["quais cidades do estado de São Paulo têm mais lanchonetes", null, "5611203"],
    ["como funciona o Pix?", null, null],
  ])("%s", (pergunta, cidade, setor) => {
    expect(interpretar(c, pergunta)).toEqual({ cidade, setor, semDados: null });
  });

  it("reconhece cidade que não está na amostra", () => {
    const nome = c.sem_dados.find((n) => n.length > 8)!;
    expect(interpretar(c, `empresas em ${nome}`)).toMatchObject({ cidade: null, semDados: nome });
  });
});
