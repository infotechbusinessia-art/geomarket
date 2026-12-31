import { A, B, NENHUM } from "@infotech/core";
import { beforeAll, describe, expect, it } from "vitest";
import { analisar, buscarNaArea, buscarNoEstado, BuscaGrande, contarPorMunicipio, contextoDe, linhasDe, pontoDe } from "../src/lib/busca";
import { escreverConsulta, filtrosLigados, lerConsulta, type Consulta } from "../src/lib/consulta";
import { responder } from "../src/lib/consultor";
import { municipio } from "../src/lib/pacote";
import { servirPacote } from "./apoio";

beforeAll(servirPacote);

const consulta = (extra: Partial<Consulta> = {}): Consulta => ({ ...lerConsulta(new URLSearchParams("uf=SP")), ...extra });
const CAMPINAS = 3509502;
const SAO_PAULO = 3550308;

describe("endereço da busca", () => {
  it.each([
    "uf=SP&cidade=3550308&vendo=queijos&raio=-23.55%2C-46.63%2C2.5&contato=telefone&porte=1.2&idade=1m&site=1&nota=1&limpa=1&cardapio=1&proprio=1&ei=1",
    "uf=MG&setor=56%2C4721102&desenho=-19.9%2C-43.9_-19.9%2C-43.8_-20%2C-43.8",
    "uf=SP&cidade=3509502&bairros=0.3.12",
    "uf=SP&cidade=3509502&st=5.6",
    "uf=SP&sub=pizzaria.hamburgueria",
    "uf=RJ",
  ])("vai e volta sem perder nada: %s", (texto) => {
    const p = escreverConsulta(lerConsulta(new URLSearchParams(texto)));
    expect(Object.fromEntries(p)).toEqual(Object.fromEntries(new URLSearchParams(texto)));
  });

  it("ignora o que não entende", () => {
    const c = lerConsulta(new URLSearchParams("uf=sp&cidade=abc&setor=5,56,x&idade=ontem&porte=9.1&raio=1,2&bairros=1"));
    expect(c).toMatchObject({ uf: "SP", cidade: null, setores: ["56"], idade: "", porte: [1], area: { tipo: "tudo" } });
    expect(filtrosLigados(c)).toBe(1);
    expect(lerConsulta(new URLSearchParams("sub=pizzaria.<b>.pizzaria.a")).sub).toEqual(["pizzaria"]);
    // Busca salva antes do filtro por tipo continua igual.
    expect(lerConsulta(new URLSearchParams("uf=SP&setor=56"))).toMatchObject({ sub: [], setores: ["56"] });
  });
});

describe("busca no pacote", () => {
  it("lista da melhor nota para a pior, sem pessoa natural, e bate com a contagem por município", async () => {
    const todas = await buscarNaArea(consulta({ cidade: CAMPINAS }));
    const comEi = await buscarNaArea(consulta({ cidade: CAMPINAS, ei: true }));
    expect(comEi.total).toBe(todas.total + todas.eiFora);
    const notas = [...todas.g].map((g, k) => todas.grupos[g]!.seg.score[todas.i[k]!]!);
    expect(notas).toEqual([...notas].sort((a, b) => b - a));
    expect([...todas.g].some((g, k) => todas.grupos[g]!.seg.a[todas.i[k]!]! & A.pessoaNatural)).toBe(false);

    const { estado } = await contextoDe("SP");
    const { n } = await contarPorMunicipio("SP", []);
    expect(n[estado.ib.indexOf(CAMPINAS)]).toBe(comEi.total);
  });

  it("no estado, soma o mesmo que as cidades do setor", async () => {
    const estado = await buscarNoEstado(consulta({ setores: ["56"], ei: true }));
    const { n } = await contarPorMunicipio("SP", ["56"]);
    expect(estado.total).toBe(n.reduce((a, b) => a + b, 0));
    expect(estado.total).toBeGreaterThan(0);
    await expect(buscarNoEstado(consulta())).rejects.toBeInstanceOf(BuscaGrande);
  });

  it("filtra por tipo de negócio, na cidade e no estado, igual à contagem publicada", async () => {
    const { estado, subtipos } = await contextoDe("SP");
    const padaria = subtipos.find((s) => s.chave === "padaria_confeitaria")!;
    const sub = ["padaria_confeitaria"];
    const { n } = await contarPorMunicipio("SP", [], sub);
    const noEstado = await buscarNoEstado(consulta({ sub, ei: true }));
    expect(noEstado.total).toBeGreaterThan(0);
    expect(noEstado.total).toBe(n.reduce((a, b) => a + b, 0));
    expect([...noEstado.g].every((g, k) => noEstado.grupos[g]!.seg.t![noEstado.i[k]!] === padaria.id)).toBe(true);
    const cidade = await buscarNaArea(consulta({ sub, cidade: CAMPINAS, ei: true }));
    expect(cidade.total).toBe(n[estado.ib.indexOf(CAMPINAS)]);
    // Dois tipos somam; tipo com setor que não o contém não traz nada.
    const dois = await buscarNaArea(consulta({ sub: [...sub, "salao_beleza"], cidade: CAMPINAS, ei: true }));
    expect(dois.total).toBeGreaterThanOrEqual(cidade.total);
    expect((await buscarNaArea(consulta({ sub, setores: ["96"], cidade: CAMPINAS }))).total).toBe(0);
  });

  it("tipo que a base não conhece não vira busca por tudo", async () => {
    expect((await buscarNaArea(consulta({ sub: ["foguetes"], cidade: CAMPINAS }))).total).toBe(0);
    expect((await buscarNoEstado(consulta({ sub: ["foguetes"] }))).total).toBe(0);
  });

  it("o consultor reconhece o tipo na pergunta e abre a busca certa", async () => {
    const r = await responder("Quantas padarias tem em Campinas?");
    const { estado } = await contextoDe("SP");
    const { n } = await contarPorMunicipio("SP", [], ["padaria_confeitaria"]);
    expect(r.texto).toContain(`Padaria e confeitaria em Campinas (SP): ${n[estado.ib.indexOf(CAMPINAS)]} `);
    expect(r.acoes[0]!.href).toContain("sub=padaria_confeitaria");
    expect((await responder("farmácias de manipulação em Campinas")).acoes[0]!.href).toContain("sub=farmacia_manipulacao");
    // Quem fala do que vende continua recebendo os compradores.
    expect((await responder("quem compra queijo em Campinas?")).acoes[0]!.href).toContain("vendo=queijos");
  });

  it("filtra por contato e entrega linhas em ordem crescente e sem repetir", async () => {
    const r = await buscarNaArea(consulta({ cidade: SAO_PAULO, contato: "telefone" }));
    expect(r.telefone).toBe(r.total);
    expect([...r.g].every((g, k) => r.grupos[g]!.seg.b[r.i[k]!]! & B.telefone)).toBe(true);
    const linhas = linhasDe(r, 5);
    expect(linhas).toHaveLength(Math.min(5, r.total));
    expect([...new Set(linhas)].sort((a, b) => a - b)).toEqual(linhas);
  });

  it("raio pega os pontos perto do centro e deixa os outros", async () => {
    const tudo = await buscarNaArea(consulta({ cidade: SAO_PAULO }));
    const { estado } = await contextoDe("SP");
    const k = [...tudo.g].findIndex((g, j) => tudo.grupos[g]!.seg.lat[tudo.i[j]!] !== NENHUM);
    const centro = pontoDe(estado, tudo.grupos[tudo.g[k]!]!, tudo.i[k]!)!;
    const perto = await buscarNaArea(consulta({ area: { tipo: "raio", centro, km: 0.05 } }));
    const longe = await buscarNaArea(consulta({ area: { tipo: "raio", centro, km: 60 } }));
    expect(perto.total).toBeGreaterThan(0);
    expect(longe.total).toBeGreaterThan(perto.total);
  });

  it("todos os bairros da cidade não passam do total dela", async () => {
    const { estado } = await contextoDe("SP");
    const m = await municipio(estado, estado.ib.indexOf(SAO_PAULO));
    const bi = m.b.n.map((_, i) => i);
    const tudo = await buscarNaArea(consulta({ cidade: SAO_PAULO, ei: true }));
    const nos = await buscarNaArea(consulta({ cidade: SAO_PAULO, ei: true, area: { tipo: "bairros", bi } }));
    expect(nos.total).toBeLessThanOrEqual(tudo.total);
    expect(nos.total).toBeGreaterThan(0);
  });
});

describe("mercado da área", () => {
  it("consumo, concorrentes e participação saem como faixa", async () => {
    const r = await analisar(consulta({ cidade: SAO_PAULO, vendo: "refeicao-fora" }));
    expect(r.consumo!.baixo).toBeLessThan(r.consumo!.meio);
    expect(r.consumo!.meio).toBeLessThan(r.consumo!.alto);
    expect(r.populacao).toBeGreaterThan(0);
    if (r.participacao) expect(r.participacao.baixo).toBeLessThanOrEqual(r.participacao.alto);
  });

  it("sem categoria, mostra só população e renda", async () => {
    expect(await analisar(consulta({ cidade: SAO_PAULO }))).toMatchObject({ categoria: null, consumo: null, participacao: null });
  });

  it("metade dos setores tem menos gente que a cidade", async () => {
    const { estado } = await contextoDe("SP");
    const m = await municipio(estado, estado.ib.indexOf(SAO_PAULO));
    const si = m.s.c.flatMap((_, i) => (i % 2 ? [i] : []));
    const parte = await analisar(consulta({ cidade: SAO_PAULO, vendo: "refeicao-fora", area: { tipo: "setores", si } }));
    const tudo = await analisar(consulta({ cidade: SAO_PAULO, vendo: "refeicao-fora" }));
    expect(parte.populacao).toBeLessThan(tudo.populacao);
    expect(parte.concorrentes!).toBeLessThanOrEqual(tudo.concorrentes!);
  });
});
