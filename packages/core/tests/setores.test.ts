import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { categoriaNoTexto, interpretar, nomeDoSetor, opcoesDeSetor, ufDoCodigo, type Categoria, type Cidades, type Cnae } from "../src/index.js";

const ler = <T,>(nome: string): T =>
  JSON.parse(readFileSync(new URL(`../../../fixtures/pacote/dados/2026-11/${nome}.json`, import.meta.url), "utf8"));
const cnae = ler<Cnae>("cnae");
const categorias = ler<Categoria[]>("categorias");
const cidades: Cidades = {
  uf: [["RN", 1], ["RS", 1], ["SP", 4], ["PA", 1], ["PB", 1]],
  ib: [2408102, 4316907, 3509502, 3550308, 3549805, 3548500, 1502400, 2509057],
  nome: ["Natal", "Santa Maria", "Campinas", "São Paulo", "São José do Rio Preto", "Santos", "Castanhal", "Mercado"],
  v: [90_000, 40_000, 190_000, 1_900_000, 90_000, 60_000, 9_000, 100],
};

describe("frases livres", () => {
  it.each([
    ["Quantos restaurantes tem em Campinas?", "SP", 3509502, "5611201"],
    ["quero vender para padarias em são josé do rio preto", "SP", 3549805, "4721102"],
    ["bares na capital São Paulo", "SP", 3550308, "5611204"],
    ["quais cidades do estado de São Paulo têm mais lanchonetes", "SP", null, "5611203"],
    ["farmácias no Rio Grande do Sul", "RS", null, "4771701"],
    ["academias Santos SP", "SP", 3548500, "9313100"],
    ["qual o melhor mercado para presente de natal", "RN", 2408102, null],
    ["mercado de queijo", null, null, null],
    ["como funciona o Pix?", null, null, null],
  ])("%s", (pergunta, uf, cidade, setor) => {
    expect(interpretar(pergunta, cidades, cnae, categorias)).toMatchObject({ uf, cidade, setor });
  });

  it("reconhece o produto que o cliente vende", () => {
    expect(categoriaNoTexto("vendo queijos artesanais", categorias)).toBe("queijos");
    expect(categoriaNoTexto("fabrico ração para cachorro", categorias)).toBe("pet");
    expect(categoriaNoTexto("consultoria tributária", categorias)).toBeNull();
  });
});

it("lista divisões e subclasses em ordem, com nome popular", () => {
  const opcoes = opcoesDeSetor(cnae);
  const i = opcoes.findIndex((o) => o.codigo === "56");
  expect(opcoes[i + 1]!.codigo).toBe("5611201");
  expect(opcoes[i + 1]!.apelidos).toContain("pizzaria");
  expect(nomeDoSetor(cnae, "5611201")).toMatch(/restaurante/i);
  expect(nomeDoSetor(cnae, "9999999")).toBeNull();
  expect(ufDoCodigo(3550308)).toBe("SP");
});
