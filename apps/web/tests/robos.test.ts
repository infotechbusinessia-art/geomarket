import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { achadosDe, duracao, pctFino, quando, repetirEnquantoVisivel, serieDiaria, topoDoEixo, type PainelRobos } from "../src/lib/robos";

const conta = vi.hoisted(() => ({ admin: false }));
vi.mock("../src/lib/conta", () => ({ useConta: () => ({ saldo: 10, admin: conta.admin, definirSaldo() {}, atualizar() {} }) }));
const { Layout } = await import("../src/componentes/Layout");
const { ConteudoEvolucao } = await import("../src/paginas/admin/Evolucao");

/** 1º/01/2027, 23:30 em Brasília (já é dia 2 em UTC). */
const AGORA = Date.parse("2027-01-02T02:30:00Z") / 1000;

describe("textos e contas da tela de evolução", () => {
  it("mostra os horários em Brasília, qualquer que seja o fuso do aparelho", () => {
    expect(quando(AGORA, AGORA)).toBe("hoje às 23:30");
    expect(quando(AGORA + 3600, AGORA)).toBe("amanhã às 00:30");
    expect(quando(AGORA - 86400, AGORA)).toBe("ontem às 23:30");
    expect(quando(AGORA + 9 * 86400, AGORA)).toBe("10/01 às 23:30");
    expect(quando(AGORA - 9 * 86400, AGORA)).toBe("23/12/2026 às 23:30");
  });

  it("escreve a duração", () => {
    expect([10, 185, 3600, 6000].map(duracao)).toEqual(["menos de 1 min", "3 min", "1 h", "1 h 40 min"]);
  });

  it("não arredonda pouco para 0% nem quase tudo para 100%", () => {
    expect(pctFino(73, 24_000_000)).toBe("0,0003%");
    expect(pctFino(0, 24_000_000)).toBe("0%");
    expect(pctFino(9999, 10_000)).toBe("99,9%");
    expect(pctFino(29, 100)).toBe("29%");
    expect(pctFino(5, 5)).toBe("100%");
    expect(pctFino(1, 0)).toBe("-");
  });

  it("rotula o denominador dos achados e troca quando há mais achados que verificadas", () => {
    expect(achadosDe("B", 54, 80, 90)).toEqual({ texto: "54 sites de 80 empresas verificadas na frente B", todo: 80 });
    expect(achadosDe("D", 1, 1, 90).texto).toBe("1 nota de 1 empresa verificada na frente D");
    expect(achadosDe("C", 9, 4, 90)).toEqual({ texto: "9 cardápios de 90 empresas no banco do site", todo: 90 });
  });

  it("completa os dias sem gravação até hoje com o acumulado anterior", () => {
    const d = (dia: string, sites: number) => ({ dia, empresas: 0, sites, cardapios: 0, notas: 0, geo: 0 });
    expect(serieDiaria([d("2026-12-30", 2), d("2027-01-01", 5)], "2027-01-02").map((x) => [x.dia, x.sites])).toEqual([
      ["2026-12-30", 2],
      ["2026-12-31", 2],
      ["2027-01-01", 5],
      ["2027-01-02", 5],
    ]);
    expect(serieDiaria([], "2027-01-02")).toEqual([]);
  });

  it("escolhe um topo redondo para o eixo", () => {
    expect([0, 2, 3, 19, 73, 410, 1000].map(topoDoEixo)).toEqual([2, 2, 4, 20, 100, 500, 1000]);
  });
});

describe("atualização automática", () => {
  afterEach(() => vi.useRealTimers());

  it("pede a cada minuto só com a aba à vista e para ao sair", () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const mudar = (hidden: boolean) => {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event("visibilitychange"));
    };
    const pedir = vi.fn();
    const parar = repetirEnquantoVisivel(pedir, 60_000, doc as unknown as Document);
    vi.advanceTimersByTime(120_000);
    expect(pedir).toHaveBeenCalledTimes(2);
    mudar(true);
    vi.advanceTimersByTime(600_000);
    expect(pedir).toHaveBeenCalledTimes(2);
    mudar(false);
    vi.advanceTimersByTime(0);
    expect(pedir).toHaveBeenCalledTimes(3);
    // Esconder e voltar antes do prazo não faz pedido extra.
    vi.advanceTimersByTime(30_000);
    mudar(true);
    mudar(false);
    vi.advanceTimersByTime(29_000);
    expect(pedir).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1_000);
    expect(pedir).toHaveBeenCalledTimes(4);
    parar();
    mudar(true);
    mudar(false);
    vi.advanceTimersByTime(600_000);
    expect(pedir).toHaveBeenCalledTimes(4);
  });
});

describe("atalho do admin", () => {
  // O React avisa que os links usam useLayoutEffect, que não roda fora do navegador. Aqui só o HTML importa.
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());
  const pagina = (caminho: string) => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [caminho] }, createElement(Layout, null, "x")));
  const atalhos = (html: string) => html.match(/href="\/admin"/g)?.length ?? 0;

  it("não aparece para visitante nem cliente", () => {
    conta.admin = false;
    for (const c of ["/", "/buscar", "/conta"]) {
      expect(atalhos(pagina(c))).toBe(0);
      expect(pagina(c)).not.toContain("Administração");
    }
  });

  it("aparece no menu e no rodapé para o admin", () => {
    conta.admin = true;
    expect(atalhos(pagina("/"))).toBe(2);
    expect(atalhos(pagina("/buscar"))).toBe(2);
  });
});

describe("tela de evolução", () => {
  const rodada = { ufs: ["SP"], fila: 1200, feitos: 40, achados: 7, erros: 2 };
  const painel = (mudancas: Partial<PainelRobos> = {}): PainelRobos => ({
    gerado_em: AGORA,
    cache_s: 60,
    github: { ok: true, erro: null, consultado_em: AGORA },
    fluxos: [
      { id: "enriquecimento", nome: "Enriquecimento", agenda: "4 vezes ao dia", situacao: "rodando", rodando_desde: AGORA - 600, ultima: null, proxima: AGORA + 3600, historico: [] },
      { id: "mensal", nome: "Carga mensal", agenda: "do 10 ao 28", situacao: "nunca_rodou", rodando_desde: null, ultima: null, proxima: AGORA + 86400, historico: [] },
    ],
    frentes: [{ frente: "B", nome: "B · Site e contatos", fluxo: "enriquecimento", situacao: "atrasado", ultimo_aviso: AGORA - 60, proxima: AGORA + 3600, ultima_rodada: rodada, estados_por_uf: { ok: 1 }, por_uf: [{ uf: "SP", estado: "ok", fila: 1200, feitos: 40, achados: 7, erros: 2, bloqueios: 0, atualizado_em: AGORA - 60 }] }],
    progresso: {
      base_a_venda: 24_000_000,
      empresas_no_d1: 90,
      sites: 54,
      cardapios: 0,
      notas: 0,
      frentes: [{ frente: "B", nome: "B · Site e contatos", verificadas: 80, achados: 54, empresas_no_d1: 90, base_a_venda: 24_000_000 }],
      por_uf: [{ uf: "SP", base_a_venda: null, empresas_no_d1: 90, verificadas: { B: 80 }, sites: 54, cardapios: 0, notas: 0, geo: 0 }],
      geo: { gravadas: 0, por_nivel: {}, ufs: [], ultima_rodada_processados: 0, ultima_rodada_melhorados: 0 },
    },
    evolucao: [{ dia: "2027-01-01", empresas: 90, sites: 54, cardapios: 0, notas: 0, geo: 0 }],
    evolucao_nota: "Acumulado por dia.",
    cotas: {
      d1_escritas: { usado: 55_000, teto: 60_000, gratis: 100_000 },
      d1_leituras: { usado: 10, teto: 3_000_000, gratis: 5_000_000 },
      nominatim: { gravadas_hoje: 0, processados_ultima_rodada_hoje: 0, limite_dia: 1000, nota: "" },
      tavily: { usadas_mes: 0, limite_mes: 900 },
      common_crawl: { usadas_mes: 0, limite_mes: 1500 },
      gemini_d: { buscas_ultimo_aviso: {}, bloqueios: [] },
      contadores_em: null,
    },
    execucoes: [],
    ...mudancas,
  });
  const tela = (p: PainelRobos) => renderToStaticMarkup(createElement(ConteudoEvolucao, { p }));

  it("mostra situação em texto, denominadores e barras acessíveis", () => {
    const html = tela(painel());
    for (const texto of ["Rodando agora", "Atrasado", "Nunca rodou", "40 processadas de 1.200 na fila", "54 sites de 80 empresas verificadas na frente B", "0,00033%", "Perto do teto: 91,6%"]) expect(html).toContain(texto);
    const barras = html.match(/<span[^>]*role="progressbar"[^>]*>/g)!;
    expect(barras.length).toBeGreaterThan(5);
    for (const b of barras) expect(b).toMatch(/aria-label="[^"]+".*aria-valuemax="[1-9]\d*".*aria-valuenow="\d+"/);
  });

  it("não inventa uso de cota que os robôs não avisaram", () => {
    expect(tela(painel())).toContain("Os robôs ainda não avisaram o uso. Limite: 900 por mês.");
    const cotas = { ...painel().cotas, contadores_em: AGORA, tavily: { usadas_mes: 90, limite_mes: 900 } };
    expect(tela(painel({ cotas }))).toContain("90 consultas no mês, de 900");
  });

  it("com o GitHub fora do ar, diz que não sabe em vez de nunca rodou", () => {
    const html = tela(painel({ github: { ok: false, erro: "GitHub respondeu 403", consultado_em: AGORA } }));
    expect(html).toContain("GitHub respondeu 403");
    expect(html).toContain("Sem informação");
    expect(html).not.toContain("Nunca rodou");
  });
});
