import { A, B, E, NENHUM, type Cnae, type Municipio, type Segmento } from "@infotech/core";
import { describe, expect, it } from "vitest";
import { mesDaBase, testeDeLinha } from "../src/lib/busca";
import { alvoDe, escreverConsulta, lerConsulta } from "../src/lib/consulta";
import { analisarEntorno, distanciaMetros, faixaCapital, rotuloPrecisao } from "../src/lib/entorno";

const CNAE: Cnae = {
  divisoes: { "56": "Alimentação", "47": "Comércio varejista" },
  subs: [
    ["5611201", "Restaurantes e similares"],
    ["4721102", "Padaria e confeitaria"],
  ],
};

function segFake(): Segmento {
  const n = 4;
  return {
    n,
    linha: 0,
    s: Uint16Array.from([0, 0, 1, 0]),
    // linha 0: ME, matriz, simples, nivel 1
    // linha 1: EPP, filial, nao-simples, nivel 3
    // linha 2: Demais, matriz, nao-simples, nivel 2
    // linha 3: EI (pn=16), nivel 4
    a: Uint8Array.from([1 | A.matriz | A.simples | (1 << 5), 2 | (3 << 5), 3 | A.matriz | (2 << 5), 1 | A.pessoaNatural | (4 << 5)]),
    b: Uint8Array.from([B.telefone | B.site, B.email, B.telefone, 0]),
    // hoje = 2026-11 = (126*12)+10 = 1522
    // idades: 6 meses (1516), 24 meses (1498), 72 meses (1450), 150 meses (1372)
    ab: Uint16Array.from([1516, 1498, 1450, 1372]),
    bi: Uint16Array.from([0, 0, 0, 0]),
    si: Uint16Array.from([0, 0, 0, 0]),
    lat: Uint16Array.from([32768, 33000, 50000, NENHUM]),
    lon: Uint16Array.from([32768, 33000, 50000, NENHUM]),
    score: Uint8Array.from([85, 65, 45, 30]),
    e: Uint8Array.from([5 | E.cardapio, 4, 0, 0]),
    t: Uint8Array.from([12, 12, 5, 0]),
  };
}

describe("novos filtros (seção CNAE, classificação, faixa de score e tempo de empresa)", () => {
  it("expande Seção CNAE (ex.: I = Alojamento e alimentação) para suas divisões", () => {
    const alvo = alvoDe(["I"], CNAE);
    expect(alvo.subs[0]).toBe(1);
    expect(alvo.subs[1]).toBe(0);
    expect([...alvo.divisoes]).toEqual([56]);
  });

  it("filtra por Simples Nacional, matriz/filial, faixa de score, natureza e novas faixas de idade", () => {
    const s = segFake();
    const hoje = mesDaBase("2026-11");
    const alvo = alvoDe([], CNAE);

    const rodar = (qs: string) => {
      const c = lerConsulta(new URLSearchParams(qs));
      const fn = testeDeLinha(c, alvo, hoje);
      return [0, 1, 2, 3].filter((i) => fn(s, i));
    };

    expect(rodar("simples=sim")).toEqual([0]);
    expect(rodar("simples=nao")).toEqual([1, 2]);
    expect(rodar("unidade=filial")).toEqual([1]);
    expect(rodar("score=excelente")).toEqual([0]);
    expect(rodar("score=boa")).toEqual([1]);
    expect(rodar("score=regular")).toEqual([2]);
    expect(rodar("nat=ei")).toEqual([3]);
    expect(rodar("idade=12m")).toEqual([0]);
    expect(rodar("idade=1a3")).toEqual([1]);
    expect(rodar("idade=5a10")).toEqual([2]);
    expect(rodar("idade=10mais&nat=todos")).toEqual([3]);

    // Round-trip URL
    const c = lerConsulta(new URLSearchParams("uf=AC&setor=I&simples=sim&unidade=matriz&score=excelente&idade=1a3"));
    expect(escreverConsulta(c).toString()).toContain("simples=sim");
    expect(escreverConsulta(c).toString()).toContain("score=excelente");
  });
});

describe("entorno, concorrência (500m / 1km), IBGE e precisão geo", () => {
  it("calcula distância Haversine, concorrentes próximos e respeita regra de 2135", () => {
    expect(distanciaMetros(-23.55, -46.63, -23.55, -46.63)).toBe(0);
    expect(Math.round(distanciaMetros(-23.55, -46.63, -23.5545, -46.63))).toBeGreaterThan(450);

    const s = segFake();
    const mun: Municipio = {
      ib: 1200401,
      s: { c: [1], b: [0], p: [840], r: [2450], f: [[10, 20, 40, 30, 15, 5, 2]], y: [-9.97], x: [-67.81] },
      b: { n: ["CENTRO"], v: [120], y: [-9.97], x: [-67.81] },
      comp: {},
      conc: {},
      cmei: {},
    };
    const caixa: [number, number, number, number] = [-10.0, -67.85, -9.95, -67.75];
    const ent0 = analisarEntorno(s, 0, caixa, mun);
    expect(ent0.temCoordenada).toBe(true);
    expect(ent0.mesmaAtividade500m).toBe(1);
    expect(ent0.mesmoSubtipo500m).toBe(1);
    expect(ent0.setor).toEqual({ populacao: 840, familias: 122, rendaPerCapita: 2450 });
    expect(ent0.precisao.rotulo).toBe("Endereço exato");

    const entEi = analisarEntorno(s, 3, caixa, mun);
    expect(entEi.temCoordenada).toBe(false);
    expect(rotuloPrecisao(1, true)).toBe("Bairro / setor censitário (EI)");
    expect(faixaCapital(50_000)).toBe("R$ 10 mil a R$ 100 mil");
  });
});
