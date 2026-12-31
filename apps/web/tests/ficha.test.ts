import { A, B, E } from "@infotech/core";
import { beforeAll, describe, expect, it } from "vitest";
import { acharLinha, buscarNaArea, contarPorMunicipio, contarTipos, contextoDe, linhasDe, mesDaBase } from "../src/lib/busca";
import { comEstesTipos, lerConsulta, type Consulta } from "../src/lib/consulta";
import { faixaDaNota, fatoresDaNota, frentesDe, ordenar } from "../src/lib/ficha";
import { selecionar } from "../src/lib/lote";
import { servirPacote } from "./apoio";

beforeAll(servirPacote);
const consulta = (extra: Partial<Consulta> = {}): Consulta => ({ ...lerConsulta(new URLSearchParams("uf=SP")), ...extra });
const SAO_PAULO = 3550308;

describe("pontuação explicada", () => {
  it("os fatores somam a pontuação publicada em todas as empresas do pacote", async () => {
    let conferidas = 0;
    for (const [uf, cidade] of [["SP", 3509502], ["SP", SAO_PAULO], ["RJ", 3304557]] as const) {
      const { br } = await contextoDe(uf);
      const a = await buscarNaArea(consulta({ uf, cidade, ei: true }));
      for (let k = 0; k < a.total; k++) {
        const { seg } = a.grupos[a.g[k]!]!;
        const fatores = fatoresDaNota(seg, a.i[k]!, mesDaBase(br.versao));
        expect(fatores.map((f) => f.nome)).not.toContain("E-mail ou site");
        const soma = fatores.reduce((t, f) => t + f.pontos, 0);
        expect(Math.min(100, Math.max(0, soma))).toBe(seg.score[a.i[k]!]);
        conferidas++;
      }
    }
    expect(conferidas).toBeGreaterThan(400);
  });

  it("dá nome à faixa", () => {
    expect([100, 80, 79, 60, 59, 40, 39, 0].map(faixaDaNota)).toEqual(["excelente", "excelente", "boa", "boa", "regular", "regular", "fraca", "fraca"]);
  });
});

describe("lista", () => {
  it("ordena por abertura sem perder nem repetir ninguém", async () => {
    const a = await buscarNaArea(consulta({ cidade: SAO_PAULO }));
    const mes = (k: number) => a.grupos[a.g[k]!]!.seg.ab[a.i[k]!]!;
    expect(ordenar(a, "nota")).toBeNull();
    const novas = [...ordenar(a, "novas")!];
    const antigas = [...ordenar(a, "antigas")!];
    const crescente = [...Array(a.total).keys()].map(mes).sort((x, y) => x - y);
    expect(antigas.map(mes)).toEqual(crescente);
    expect(novas.map(mes)).toEqual([...crescente].reverse());
    expect(new Set(novas).size).toBe(a.total);
  });

  it("filtra cardápio e contato de contador, e conta quem não tem tipo", async () => {
    const tudo = await buscarNaArea(consulta({ cidade: SAO_PAULO }));
    const bits = (a: typeof tudo) => [...a.g].map((g, k) => [a.grupos[g]!.seg.b[a.i[k]!]!, a.grupos[g]!.seg.e[a.i[k]!]!, a.grupos[g]!.seg.t[a.i[k]!]!] as const);
    const cardapio = await buscarNaArea(consulta({ cidade: SAO_PAULO, cardapio: true }));
    expect(cardapio.total).toBe(bits(tudo).filter(([, e]) => e & E.cardapio).length);
    const proprio = await buscarNaArea(consulta({ cidade: SAO_PAULO, semContador: true }));
    expect(proprio.total).toBe(bits(tudo).filter(([b]) => !(b & (B.telefoneContador | B.emailContador))).length);
    expect(tudo.semTipo).toBe(bits(tudo).filter(([, , t]) => !t).length);
  });

  it("cota só as escolhidas, no preço do servidor", async () => {
    const a = await buscarNaArea(consulta({ cidade: SAO_PAULO }));
    const tres = new Set(linhasDe(a).slice(0, 3));
    const s = selecionar(a, Infinity, [], tres);
    expect(s.linhas).toEqual([...tres]);
    expect(s.creditos.essencial).toBe(3);
    expect(s.creditos.vertical).toBeGreaterThanOrEqual(s.creditos.completo);
    expect(selecionar(a, Infinity, [new Set([[...tres][0]!])], tres)).toMatchObject({ pulados: 1 });
  });

  it("conta os tipos do lugar igual à busca", async () => {
    const { subtipos, estado } = await contextoDe("SP");
    const padaria = subtipos.find((s) => s.chave === "padaria_confeitaria")!;
    const divisoes = [...new Set(padaria.cnaes.map((x) => Number(x.slice(0, 2))))];
    const { n } = await contarPorMunicipio("SP", [], [padaria.chave]);
    expect((await contarTipos("SP", null, divisoes)).get(padaria.id)).toBe(n.reduce((a, b) => a + b, 0));
    expect((await contarTipos("SP", SAO_PAULO, divisoes)).get(padaria.id) ?? 0).toBe(n[estado.ib.indexOf(SAO_PAULO)]);
  });

  it("tipo fora dos setores escolhidos abre a busca para todos", async () => {
    const { categorias, subtipos, cnae } = await contextoDe("SP");
    const c = consulta({ vendo: "queijos" });
    expect(comEstesTipos(c, ["pizzaria"], categorias, subtipos, cnae)).toEqual({ sub: ["pizzaria"] });
    expect(comEstesTipos(c, ["academia"], categorias, subtipos, cnae)).toEqual({ sub: ["academia"], setores: [], todos: true });
    expect(comEstesTipos(consulta(), ["academia"], categorias, subtipos, cnae)).toEqual({ sub: ["academia"] });
  });
});

describe("empresa pelo número da linha", () => {
  it("acha a mesma empresa da lista e recusa linha de outra cidade", async () => {
    const a = await buscarNaArea(consulta({ cidade: SAO_PAULO }));
    const g = a.grupos[a.g[0]!]!;
    const linha = g.seg.linha + a.i[0]!;
    const r = (await acharLinha("SP", SAO_PAULO, linha))!;
    expect(r.grupo.seg.score[r.i]).toBe(g.seg.score[a.i[0]!]);
    expect(frentesDe(r.grupo.seg, r.i).map((f) => f.frente)).toEqual(["A", "B", "C", "D"]);
    expect(await acharLinha("SP", 3509502, linha)).toBeNull();
    expect(await acharLinha("SP", 1, linha)).toBeNull();
  });

  it("o arquivo público do empresário individual não tem contato, ponto no mapa nem mês de abertura", async () => {
    const a = await buscarNaArea(consulta({ cidade: SAO_PAULO, ei: true }));
    let quantos = 0;
    for (let k = 0; k < a.total; k++) {
      const { seg } = a.grupos[a.g[k]!]!;
      const i = a.i[k]!;
      if (!(seg.a[i]! & A.pessoaNatural)) continue;
      quantos++;
      expect(seg.b[i]! & (B.telefone | B.email | B.celular | B.site)).toBe(0);
      expect(seg.lat[i]).toBe(65535);
      expect(seg.ab[i]! % 12).toBe(0);
    }
    expect(quantos).toBeGreaterThan(0);
  });
});
