import { beforeEach, describe, expect, it, vi } from "vitest";
import { soCitaNumerosDe } from "../src/consultor.js";
import { contaAcimaDoCorte, parseNeuronsFromAnalytics } from "../src/quotas/accountUsage.js";
import {
  COTAS_DEFAULT,
  limparCacheCotas,
  validarCotasConfig,
} from "../src/quotas/config.js";
import { CODIGO_ADMIN, EMAIL_ADMIN, criarKv, item, montar, pedido } from "./apoio.js";

beforeEach(() => limparCacheCotas());

const PERGUNTA = {
  mensagem: "Quantos restaurantes tem em Campinas?",
  fatos: "Restaurantes em Campinas: 1.234 empresas à venda.",
};

function ia(content: string, usage = { prompt_tokens: 500, completion_tokens: 100 }) {
  return { run: vi.fn(async () => ({ choices: [{ message: { content } }], usage })) };
}

describe("consultor", () => {
  it("sem IA, ou com ela desligada no painel, o site fica com a resposta da base", async () => {
    const semIa = await montar().cliente("/v1/ia/mensagens", PERGUNTA);
    expect(semIa.json).toEqual({ resposta: null, modo: "dados", motivo: "ia_indisponivel" });
    const AI = ia("Resposta.");
    const { cliente, banco } = montar({ AI });
    banco.sql.exec("INSERT INTO controle VALUES ('ia', '0', 'dono', 1)");
    expect((await cliente("/v1/ia/mensagens", PERGUNTA)).json.motivo).toBe("ia_indisponivel");
    expect(AI.run).not.toHaveBeenCalled();
  });

  it("escolhe só uma categoria que existe", async () => {
    const produto = { texto: "vendo picanha para churrascaria" };
    const a = await montar({ AI: ia("carne_bovina") }).cliente("/v1/ia/categoria", produto);
    const ids = (await import("../../../fixtures/pacote/dados/2026-11/categorias.json")).default.map((c) => c.id);
    expect(a.json.categoria).toBe(ids.includes("carne_bovina") ? "carne_bovina" : null);
    const b = await montar({ AI: ia(`${ids[0]}: é isso`) }).cliente("/v1/ia/categoria", produto);
    expect(b.json).toMatchObject({ categoria: ids[0], modo: "ia" });
    const c = await montar({ AI: ia("foguetes") }).cliente("/v1/ia/categoria", produto);
    expect(c.json.categoria).toBeNull();
  });

  it("com IA, usa o texto dela e registra o consumo real de neurons", async () => {
    const AI = ia("Há 1.234 restaurantes em Campinas.");
    const { cliente, banco } = montar({ AI });
    const r = await cliente("/v1/ia/mensagens", PERGUNTA);
    expect(r.json).toMatchObject({ modo: "ia", usadas: 1, limite: 5 });
    // 500 × 0,009091 + 100 × 0,027273 = 7,3
    expect(banco.sql.prepare("SELECT neurons FROM uso_dia").get()).toEqual({ neurons: 8 });
  });

  it("descarta resposta da IA com número que não está nos dados", async () => {
    const { cliente } = montar({ AI: ia("Campinas tem 98.765 restaurantes.") });
    expect((await cliente("/v1/ia/mensagens", PERGUNTA)).json.modo).toBe("dados");
    expect(soCitaNumerosDe("São 1.234 empresas", "1234 empresas")).toBe(true);
  });

  it("para de chamar a IA na 6ª pergunta do dia", async () => {
    const AI = ia("Resposta.");
    const { cliente } = montar({ AI });
    for (let i = 0; i < 5; i++) await cliente("/v1/ia/mensagens", PERGUNTA);
    const r = await cliente("/v1/ia/mensagens", PERGUNTA);
    expect(r.json).toMatchObject({ modo: "dados", motivo: "limite_diario" });
    expect(AI.run).toHaveBeenCalledTimes(5);
  });

  it("para no teto próprio (default 60%) e, com analytics, no corte da conta (95%)", async () => {
    const AI = ia("Resposta.");
    const a = montar({ AI });
    // 60% de 10_000 = 6000
    a.banco.sql.exec("INSERT INTO uso_dia (dia, neurons) VALUES (date('now'), 5990)");
    expect((await a.cliente("/v1/ia/mensagens", PERGUNTA)).json.motivo).toBe("geomarket_cap");
    expect(a.banco.sql.prepare("SELECT neurons FROM uso_dia").get()).toEqual({ neurons: 5990 });
    const b = montar({ AI, MOCK_ACCOUNT_AI_NEURONS: "9500" });
    const r = await b.cliente("/v1/ia/mensagens", PERGUNTA);
    expect(r.status).toBe(503);
    expect(r.json.motivo).toBe("corte_conta");
    expect(AI.run).not.toHaveBeenCalled();
  });

  it("lê neurons do analytics da Cloudflare", () => {
    const grupos = [{ sum: { neurons: 10 } }, { sum: { neurons: 5 } }];
    expect(
      parseNeuronsFromAnalytics({
        data: { viewer: { accounts: [{ workersAiAdaptiveGroups: grupos }] } },
      }),
    ).toBe(15);
  });
});

describe("travas de cota e de abuso", () => {
  it.each([
    // default servicos_pct=60 → 60% das cotas Free
    ["requisicoes", 60_000],
    ["d1_lidas", 3_000_000],
    ["d1_gravadas", 60_000],
  ])("%s no teto de 60%% (default) responde 429", async (coluna, teto) => {
    const { cliente, banco } = montar();
    banco.sql.exec(`INSERT INTO uso_dia (dia, ${coluna}) VALUES (date('now'), ${teto - 1})`);
    expect((await cliente("/v1/pacotes")).status).toBe(200);
    expect((await cliente("/v1/pacotes")).status).toBe(429);
  });

  it("conta requisições e linhas em uma gravação por pedido", async () => {
    const { cliente, banco } = montar();
    await cliente("/api/previa?uf=SP&l=AQ==&q=Teste&total=1");
    const uso = banco.sql.prepare("SELECT * FROM uso_dia").get() as Record<string, number>;
    expect(uso.requisicoes).toBe(1);
    expect(uso.d1_lidas).toBeGreaterThanOrEqual(1);
    expect(uso.d1_gravadas).toBeGreaterThanOrEqual(2);
  });

  it("limita pedidos por minuto", async () => {
    const { cliente } = montar({ PUBLIC_RATE_LIMIT_PER_MIN: "3" });
    const status = [];
    for (let i = 0; i < 4; i++) status.push((await cliente("/v1/pacotes")).status);
    expect(status).toEqual([200, 200, 200, 429]);
  });
});

describe("admin", () => {
  const entrar = { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN };

  it("exige sessão em todas as rotas", async () => {
    const { cliente } = montar();
    for (const rota of ["painel", "resumo", "exportar?tabela=uf", "qualquer"]) {
      expect((await cliente(`/api/admin/${rota}`)).status).toBe(401);
    }
  });

  it("código errado, e-mail errado e código já usado não entram", async () => {
    const { cliente, navegador } = montar();
    expect((await cliente("/api/admin/entrar", { ...entrar, codigo: "123456" })).status).toBe(401);
    expect((await cliente("/api/admin/entrar", { ...entrar, email: "x@x.com" })).status).toBe(401);
    expect((await cliente("/api/admin/entrar", entrar)).status).toBe(200);
    expect((await navegador()("/api/admin/entrar", entrar)).status).toBe(401);
    expect((await cliente("/api/admin/painel")).status).toBe(200);
    await cliente("/api/admin/sair", {});
    expect((await cliente("/api/admin/painel")).status).toBe(401);
  });

  it("trava tentativas repetidas", async () => {
    const { cliente } = montar();
    const status = [];
    for (let i = 0; i < 6; i++) {
      status.push((await cliente("/api/admin/entrar", { ...entrar, codigo: `${i}` })).status);
    }
    expect(status.at(-1)).toBe(429);
  });

  it("mostra números reais, filtra por setor e estado e exporta CSV", async () => {
    const { cliente } = montar();
    await cliente("/v1/compras", pedido([item([1])]));
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    await cliente(`/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`, {});
    await cliente("/api/admin/entrar", entrar);

    const { json, texto } = await cliente("/api/admin/painel?dias=7");
    expect(json.base.total).toMatchObject({ total: 677 });
    expect(json.base.por_uf.map((u: { uf: string; total: number }) => [u.uf, u.total])).toEqual([["SP", 471], ["RJ", 206]]);
    expect(json.negocio).toMatchObject({ creditos_vendidos: 500, empresas_entregues: 1, contas: 1 });
    expect(json.negocio.por_dia).toHaveLength(7);
    expect(texto).not.toMatch(/EMPRESA \d|@empresa|\d{14}/);

    const rj = await cliente("/api/admin/painel?setor=56&uf=RJ");
    expect(rj.json.base.total.total).toBe(rj.json.base.por_uf[0].total);
    expect(rj.json.base.por_setor).toHaveLength(1);
    expect((await cliente("/api/admin/painel?uf=XX")).status).toBe(400);
    const csv = await cliente("/api/admin/exportar?tabela=uf&setor=56");
    expect(csv.texto).toContain("uf;mei;total;pessoa_natural;telefone");
  });

  it("entra com o código do e-mail, que só vai para quem é admin", async () => {
    const enviados: string[] = [];
    vi.stubGlobal("fetch", async (_: string, r: RequestInit) => {
      enviados.push(JSON.parse(String(r.body)).text);
      return new Response("{}");
    });
    const { cliente } = montar({ EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "k", EMAIL_FROM: "a@b.com" });
    expect((await cliente("/api/admin/codigo", { email: "x@x.com" })).json).toEqual({ ok: true });
    expect(enviados).toEqual([]);
    await cliente("/api/admin/codigo", { email: EMAIL_ADMIN });
    const codigo = enviados[0]!.match(/\d{6}/)![0];
    expect((await cliente("/api/admin/entrar", { email: "x@x.com", codigo })).status).toBe(401);
    expect((await cliente("/v1/entrar", { email: EMAIL_ADMIN, codigo })).status).toBe(401);
    expect((await cliente("/api/admin/entrar", { email: EMAIL_ADMIN, codigo })).status).toBe(200);
    vi.unstubAllGlobals();
  });

  it("botões gravam só controles conhecidos e o pedido de remoção aparece sem o CNPJ inteiro", async () => {
    const { cliente } = montar();
    await cliente("/api/admin/entrar", entrar);
    expect((await cliente("/api/admin/controle", { chave: "apagar:tudo", valor: true })).status).toBe(400);
    await cliente("/api/admin/controle", { chave: "fonte:google_maps", valor: false });
    await cliente("/api/admin/controle", { chave: "reprocessar:SP" });
    await cliente("/api/admin/optout", { cnpj: "20000036000182" });
    const { json, texto } = await cliente("/api/admin/painel");
    expect(json.fontes.find((f: { fonte: string }) => f.fonte === "google_maps").ligado).toBe(false);
    expect(Number(json.controles["reprocessar:SP"])).toBeGreaterThan(0);
    expect(json.optout.pedidos[0]).toMatchObject({ cnpj: "20.•••.•••/0001-••", canal: "admin" });
    expect(texto).not.toContain("20000036000182");
  });
});

describe("robôs", () => {
  const ROBO_TOKEN = "segredo-dos-robos-com-24-letras";
  const cabecalho = { authorization: `Bearer ${ROBO_TOKEN}` };

  it("exige o segredo", async () => {
    expect((await montar().cliente("/api/robos/controle", undefined, { authorization: "Bearer " })).status).toBe(401);
    const { cliente } = montar({ ROBO_TOKEN });
    expect((await cliente("/api/robos/optout")).status).toBe(401);
    expect((await cliente("/api/robos/optout", undefined, cabecalho)).json).toEqual({ cnpjs: [] });
  });

  it("o progresso aparece no painel e devolve o que o dono pausou", async () => {
    const { cliente } = montar({ ROBO_TOKEN });
    await cliente("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
    await cliente("/api/admin/controle", { chave: "fonte:sites", valor: false });
    const p = { frente: "B", uf: "SP", estado: "rodando", fila: 100, feitos: 40, achados: 12, erros: 1, por_minuto: 55.5 };
    const r = await cliente("/api/robos/progresso", p, cabecalho);
    expect(r.json.controles).toEqual({ "fonte:sites": "0" });
    await cliente("/api/robos/progresso", { ...p, estado: "erro", detalhe: "sem rede" }, cabecalho);
    const { json } = await cliente("/api/admin/painel");
    expect(json.robos).toMatchObject([{ frente: "B", uf: "SP", estado: "erro", feitos: 40 }]);
    // COALESCE: erro com ultimo_sucesso null preserva o sucesso anterior (rodando com feitos).
    expect(json.robos[0].ultimo_sucesso).toBeGreaterThan(0);
    const resumo = await cliente("/api/robos/resumo", {}, cabecalho);
    expect(resumo.json.enviado).toBe(false);
    expect(resumo.json.texto).toContain("B SP (sem rede)");
  });

  it("aceita estado quebrada e ultimo_sucesso null", async () => {
    const { cliente } = montar({ ROBO_TOKEN });
    const r = await cliente(
      "/api/robos/progresso",
      {
        frente: "D",
        uf: "AC",
        estado: "quebrada",
        fila: 15,
        feitos: 0,
        achados: 0,
        erros: 1,
        bloqueios: 1,
        por_minuto: 0,
        detalhe: "autoteste sem nota",
        ultimo_sucesso: null,
      },
      cabecalho,
    );
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    await cliente("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
    const { json } = await cliente("/api/admin/painel");
    expect(json.robos).toEqual(
      expect.arrayContaining([expect.objectContaining({ frente: "D", uf: "AC", estado: "quebrada", ultimo_sucesso: null })]),
    );
  });
});

describe("config de cotas (KV + corte da conta)", () => {
  it("default seguro é 60/60/95", () => {
    expect(validarCotasConfig(null)).toMatchObject({ ...COTAS_DEFAULT, fonte: "default" });
    expect(validarCotasConfig({})).toMatchObject({ ...COTAS_DEFAULT, fonte: "default" });
  });

  it("KV 80% é aceito; 95% no teto próprio é clampado a 80", () => {
    const ok = validarCotasConfig({ workers_ai_pct: 80, servicos_pct: 80, corte_conta_pct: 95 });
    expect(ok).toMatchObject({ workers_ai_pct: 80, servicos_pct: 80, corte_conta_pct: 95, fonte: "kv", clamped: false });
    const alto = validarCotasConfig({ workers_ai_pct: 95, servicos_pct: 90, corte_conta_pct: 95 });
    expect(alto.workers_ai_pct).toBe(80);
    expect(alto.servicos_pct).toBe(80);
    expect(alto.clamped).toBe(true);
    expect(alto.fonte).toBe("kv");
  });

  it("GET/PUT /api/admin/cotas grava no KV e audita", async () => {
    // Analytics mock ok (baixo uso) para o teto KV 80% valer sem fail-safe.
    const { cliente, banco, kv } = montar({ MOCK_ACCOUNT_AI_NEURONS: "100" });
    expect((await cliente("/api/admin/cotas")).status).toBe(401);
    await cliente("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
    const get = await cliente("/api/admin/cotas");
    expect(get.json).toMatchObject({ workers_ai_pct: 60, servicos_pct: 60, corte_conta_pct: 95 });
    const put = await cliente.put("/api/admin/cotas", {
      workers_ai_pct: 80,
      servicos_pct: 70,
      corte_conta_pct: 95,
    });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ workers_ai_pct: 80, servicos_pct: 70, fonte: "kv" });
    expect(JSON.parse((await kv!.get("config:cotas")) as string)).toEqual({
      workers_ai_pct: 80,
      servicos_pct: 70,
      corte_conta_pct: 95,
    });
    const aud = banco.sql.prepare("SELECT acao, de, para, por FROM admin_auditoria").get() as {
      acao: string;
      de: string;
      para: string;
      por: string;
    };
    expect(aud.acao).toBe("cotas");
    expect(aud.por).toBe(EMAIL_ADMIN);
    expect(JSON.parse(aud.para).workers_ai_pct).toBe(80);
    limparCacheCotas();
    const painel = await cliente("/api/admin/painel");
    expect(painel.json.cotas_config.workers_ai_pct).toBe(80);
    expect(painel.json.cotas.find((c: { recurso: string }) => c.recurso === "ai_neurons").teto).toBe(8000);
  });

  it("corte 95% da conta dispara 503; analytics indisponível → fail-safe e alerta", async () => {
    expect(
      contaAcimaDoCorte(
        {
          ok: true,
          fetchedAt: 1,
          source: "mock",
          recursos: { ai_neurons: 9500 },
        },
        95,
      ).ativo,
    ).toBe(true);

    const AI = ia("Resposta.");
    const semAnalytics = montar({ AI, MOCK_ACCOUNT_AI_NEURONS: "unavailable" });
    await semAnalytics.cliente("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
    // Com fail-safe, teto próprio efetivo ≤ 60% mesmo se KV pedir 80
    await semAnalytics.cliente.put("/api/admin/cotas", {
      workers_ai_pct: 80,
      servicos_pct: 80,
      corte_conta_pct: 95,
    });
    limparCacheCotas();
    const painel = await semAnalytics.cliente("/api/admin/painel");
    expect(painel.json.corte_conta.disponivel).toBe(false);
    expect(painel.json.corte_conta.alerta).toBe("corte da conta indisponível");
    expect(painel.json.ia.alerta).toBe("corte da conta indisponível");
    // Cap efetivo no snapshot com fail-safe: 60% → 6000 (não 8000)
    expect(painel.json.cotas.find((c: { recurso: string }) => c.recurso === "ai_neurons").teto).toBe(6000);

    const comCorte = montar({ AI, MOCK_ACCOUNT_AI_NEURONS: "9600" });
    const r = await comCorte.cliente("/v1/ia/mensagens", PERGUNTA);
    expect(r.status).toBe(503);
    expect(r.json.motivo).toBe("corte_conta");
  });
});

import { corteEfetivoPct as _corteEf, cfgComFailSafe as _fs } from "../src/quotas/config.js";
describe("ajustes Cofounder 31/12", () => {
  it("corte cai para 90% quando o teto passa de 60%", () => {
    expect(_corteEf({ workers_ai_pct: 60, servicos_pct: 60, corte_conta_pct: 95 } as any)).toBe(95);
    expect(_corteEf({ workers_ai_pct: 80, servicos_pct: 60, corte_conta_pct: 95 } as any)).toBe(90);
    expect(_corteEf({ workers_ai_pct: 61, servicos_pct: 80, corte_conta_pct: 85 } as any)).toBe(85);
  });
  it("fail-safe volta a 60 mesmo com KV em 80", () => {
    const c = _fs({ workers_ai_pct: 80, servicos_pct: 80, corte_conta_pct: 95 } as any, false);
    expect(c.workers_ai_pct).toBe(60);
    expect(c.servicos_pct).toBe(60);
  });
});
