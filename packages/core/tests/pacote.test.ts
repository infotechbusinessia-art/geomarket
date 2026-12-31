import { describe, expect, it } from "vitest";
import { abrirSegmento, compactar, descompactar, NENHUM, slug, subtiposNoTexto } from "../src/index.js";

describe("pacote público", () => {
  it("lê as colunas na ordem em que o pipeline grava", () => {
    const n = 2;
    const u16 = (...v: number[]) => [...v.map((x) => x & 255), ...v.map((x) => x >> 8)];
    const corpo = Uint8Array.from([
      ...u16(300, 5), 7, 16, 1, 4, ...u16(1380, 1401), ...u16(0, 1), ...u16(9, NENHUM), ...u16(65534, NENHUM), ...u16(1, NENHUM), 80, 10, 0, 34,
    ]);
    const s = abrirSegmento(corpo, n, 100);
    expect([...s.s, ...s.a, ...s.b, ...s.ab]).toEqual([300, 5, 7, 16, 1, 4, 1380, 1401]);
    expect([...s.bi, ...s.si, ...s.lat, ...s.lon]).toEqual([0, 1, 9, NENHUM, 65534, NENHUM, 1, NENHUM]);
    expect([...s.score, ...s.e, s.linha]).toEqual([80, 10, 0, 34, 100]);
    expect(() => abrirSegmento(corpo.subarray(1), n, 0)).toThrow();
  });

  it("lê o subtipo no 17º byte e continua abrindo pacotes de 16", () => {
    const velho = new Uint8Array(2 * 16).fill(1);
    const novo = Uint8Array.from([...velho, 2, 0]);
    expect([...abrirSegmento(novo, 2, 0, 17).t]).toEqual([2, 0]);
    expect([...abrirSegmento(velho, 2, 0).t]).toEqual([0, 0]);
    expect(abrirSegmento(novo, 2, 0, 17).e).toEqual(abrirSegmento(velho, 2, 0).e);
    expect(() => abrirSegmento(novo, 2, 0)).toThrow();
  });

  it("guarda listas de linhas em pouco espaço", () => {
    const linhas = [0, 1, 5, 200, 4_300_000, 4_300_001];
    expect(descompactar(compactar(linhas))).toEqual(linhas);
    expect(descompactar(compactar([]))).toEqual([]);
    expect(compactar(Array.from({ length: 1000 }, (_, i) => 1_000_000 + i)).length).toBeLessThan(1400);
    expect(() => compactar([2, 1])).toThrow();
  });

  it("faz o mesmo slug do pipeline", () => {
    expect(slug("São José do Rio Preto")).toBe("sao-jose-do-rio-preto");
    expect(slug("Olho d'Água das Cunhãs")).toBe("olho-d-agua-das-cunhas");
  });
});

describe("tipos de negócio citados pelo nome", () => {
  const lista = [
    [1, "Pizzaria"], [2, "Padaria e confeitaria"], [3, "Farmácia e drogaria"], [4, "Farmácia de manipulação"], [5, "Bar e boteco"], [6, "Salão de beleza"],
  ].map(([id, nome]) => ({ id: Number(id), chave: String(id), nome: String(nome), grupo: "", cnaes: [] })); // prettier-ignore
  it.each([
    ["Quantas pizzarias em Campinas?", [1]],
    ["confeitarias e padarias", [2]],
    ["farmácias de manipulação em SP", [4]],
    ["farmacias", [3]],
    ["bares em Barueri", [5]],
    ["salões de beleza", [6]],
    ["Quantas empresas em Barra Mansa?", []],
  ])("%s", (frase, ids) => expect(subtiposNoTexto(frase, lista).map((s) => s.id)).toEqual(ids));
});
