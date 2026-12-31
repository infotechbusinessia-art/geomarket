import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { criarClassificador, semCpf, type DicionarioSubtipos, type EntradaSubtipo } from "../src/index.js";

const ler = (p: string) => JSON.parse(readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8"));
const c = criarClassificador(ler("data/ref/subtipos.json") as DicionarioSubtipos);
type Vetor = { obs: string; entrada: EntradaSubtipo; esperado: { subtipo: string | null; confianca: [number, number] }; saida: object };
const { vetores } = ler("fixtures/subtipos/vetores.json") as { vetores: Vetor[] };

describe("subtipo", () => {
  it("dá o mesmo resultado que o motor em Python em todos os vetores", () => {
    expect(vetores.length).toBeGreaterThanOrEqual(200);
    for (const v of vetores) {
      const { id, chave, confianca, origem, ambiguo, candidatos } = c.classificar(v.entrada);
      expect({ id, confianca, origem, ambiguo, candidatos }, v.obs).toEqual(v.saida);
      if (v.esperado.subtipo !== null) expect(chave, v.obs).toBe(v.esperado.subtipo);
      expect(confianca, v.obs).toBeGreaterThanOrEqual(v.esperado.confianca[0]);
      expect(confianca, v.obs).toBeLessThanOrEqual(v.esperado.confianca[1]);
    }
  });

  it("tira CPF do nome, inclusive dois seguidos e com espaços", () => {
    for (const n of ["ANA 123.456.789-09", "12345678909 98765432100 ANA", "ANA 123 456 789 09 BAR"]) expect(semCpf(n)).not.toMatch(/\d/);
  });

  it("explica a decisão e lista as escolhas possíveis da atividade", () => {
    const r = c.classificar({ cnae: "5611201", fantasia: "PIZZARIA BELLA", razao: "BELLA PIZZAS LTDA" });
    expect(r.evidencias.map((e) => [e.campo, e.termo])).toEqual([["fantasia", "PIZZARIA"], ["razao", "PIZZA"]]);
    expect(c.permitidos("9602501").map((s) => s.chave)).toContain("barbearia");
    expect(c.permitidos("9602501").map((s) => s.chave)).not.toContain("pizzaria");
    expect(c.permitidos("0000000")).toEqual([]);
  });

  it("reconhece subtipos citados num pedido em texto livre", () => {
    expect(c.citados("pizzarias em Campinas").map((s) => s.chave)).toEqual(["pizzaria"]);
    expect(c.citados("barbearias e pet shops no Recife").map((s) => s.chave)).toEqual(["barbearia", "pet_shop"]);
    expect(c.citados("empresas em São Paulo")).toEqual([]);
  });
});
