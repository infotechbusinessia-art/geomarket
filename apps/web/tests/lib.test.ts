import { describe, expect, it } from "vitest";
import { extrairCnpjs, linhasDeTexto } from "../src/lib/cnpjs";
import { capitalizar, creditos, reais } from "../src/lib/formato";

describe("leitura da base do cliente", () => {
  it("lê CSV com cabeçalho, pontuação, zeros perdidos no Excel e repetidos", () => {
    const csv = 'Nome;CNPJ;Fone\r\n"Loja A";11.222.333/0001-81;1133334444\r\nB;191;x\r\nC;11222333000181;\r\n';
    expect(extrairCnpjs(linhasDeTexto(csv))).toEqual(["11222333000181", "00000000000191"]);
    expect(extrairCnpjs([["cnpj"], [33000167000101], [191000001]])).toEqual(["33000167000101"]);
    expect(extrairCnpjs([["CNPJ"], [1415000180]])).toEqual(["00001415000180"]);
  });

  it("aceita lista colada, um por linha ou separados por vírgula", () => {
    expect(extrairCnpjs(linhasDeTexto("11.222.333/0001-81\n33.000.167/0001-01"))).toHaveLength(2);
    expect(extrairCnpjs(linhasDeTexto("11222333000181, 33000167000101"))).toHaveLength(2);
  });

  it("não confunde CPF ou telefone com CNPJ", () => {
    expect(extrairCnpjs([["Cliente", "Doc"], ["Ana", "52998224725"], ["Bia", "11999998888"]])).toEqual([]);
  });
});

describe("formatos", () => {
  it("escreve em português", () => {
    expect(creditos(1)).toBe("1 crédito");
    expect(creditos(1800)).toBe("1.800 créditos");
    expect(reais(49)).toMatch(/R\$\s49,00/);
    expect(capitalizar("PADARIA SÃO JOÃO DO CENTRO")).toBe("Padaria São João do Centro");
    expect(capitalizar("PAPAGAIO'S E L'ARTE")).toBe("Papagaio's e L'Arte");
  });
});
