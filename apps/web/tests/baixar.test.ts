import { describe, expect, it } from "vitest";
import { recortarEntrega, SITUACAO, type Entrega } from "../src/lib/baixar";

const entrega: Entrega = {
  compra: { id: "a", versao: "2026-11", descricao: "Teste", qtd: 3, creditos: 3, criada_em: 0 },
  colunas: ["CNPJ", "Telefone", "Bairro"],
  empresas: [["1", "11", "Centro"], ["2", null, "Sé"], ["3", "33", null]],
  etiquetas: [10, 20, 30],
};
const situacao = (t: number) => (t === 20 ? "Virou cliente" : "Novo");

describe("exportação", () => {
  it("leva só as colunas e as situações pedidas, sem trocar a linha de ninguém", () => {
    const r = recortarEntrega(entrega, new Set(["Bairro", "CNPJ", SITUACAO]), situacao, (t) => t !== 10);
    expect(r.colunas).toEqual([SITUACAO, "CNPJ", "Bairro"]);
    expect(r.empresas).toEqual([["Virou cliente", "2", "Sé"], ["Novo", "3", null]]);
    expect(r.etiquetas).toEqual([20, 30]);
  });

  it("sem escolha nenhuma, o arquivo fica vazio", () => {
    expect(recortarEntrega(entrega, new Set(), situacao, () => false)).toMatchObject({ colunas: [], empresas: [] });
  });
});
