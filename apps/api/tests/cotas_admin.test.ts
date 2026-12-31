import { describe, expect, it, vi } from "vitest";
import { soCitaNumerosDe } from "../src/consultor.js";
import { parseNeuronsFromAnalytics } from "../src/quotas/accountUsage.js";
import { CODIGO_ADMIN, EMAIL_ADMIN, itens, montar } from "./apoio.js";

const PERGUNTA = { mensagem: "Quantos restaurantes tem em Campinas?" };

function ia(content: string, usage = { prompt_tokens: 500, completion_tokens: 100 }) {
  return { run: vi.fn(async () => ({ choices: [{ message: { content } }], usage })) };
}

describe("consultor", () => {
  it("sem IA, responde com números da base e link para a busca", async () => {
    const { cliente } = montar();
    const r = await cliente("/v1/ia/mensagens", PERGUNTA);
    expect(r.json.modo).toBe("dados");
    expect(r.json.resposta).toMatch(/Restaurantes e similares em Campinas: \d+ empresas? à venda/);
    expect(r.json.acoes[0].href).toBe("/buscar?cidade=6291&setor=5611201");
  });

  it("com IA, usa o texto dela e registra o consumo real de neurons", async () => {
    const AI = ia("Há restaurantes em Campinas na amostra.");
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

  it("para no teto de 15% e, com analytics, nos 70% da conta", async () => {
    const AI = ia("Resposta.");
    const a = montar({ AI });
    a.banco.sql.exec("INSERT INTO uso_dia (dia, neurons) VALUES (date('now'), 1490)");
    expect((await a.cliente("/v1/ia/mensagens", PERGUNTA)).json.motivo).toBe("geomarket_cap");
    expect(a.banco.sql.prepare("SELECT neurons FROM uso_dia").get()).toEqual({ neurons: 1490 });
    const b = montar({ AI, MOCK_ACCOUNT_AI_NEURONS: "7000" });
    expect((await b.cliente("/v1/ia/mensagens", PERGUNTA)).json.motivo).toBe("account_soft_limit");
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
    ["requisicoes", 20_000],
    ["d1_lidas", 1_000_000],
    ["d1_gravadas", 20_000],
  ])("%s no teto de 20%% responde 429", async (coluna, teto) => {
    const { cliente, banco } = montar();
    banco.sql.exec(`INSERT INTO uso_dia (dia, ${coluna}) VALUES (date('now'), ${teto - 1})`);
    expect((await cliente("/v1/pacotes")).status).toBe(200);
    expect((await cliente("/v1/pacotes")).status).toBe(429);
  });

  it("conta requisições e linhas em uma gravação por pedido", async () => {
    const { cliente, banco } = montar();
    await cliente("/api/busca?setor=56");
    const uso = banco.sql.prepare("SELECT * FROM uso_dia").get() as Record<string, number>;
    expect(uso.requisicoes).toBe(1);
    expect(uso.d1_lidas).toBeGreaterThan(2);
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
    for (const rota of ["painel", "cotas", "exportar?tabela=cidades", "qualquer"]) {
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

  it("mostra números reais, filtra por setor e exporta CSV", async () => {
    const { cliente } = montar();
    await cliente("/v1/compras", { itens: itens(1), idem: "compra-0001" });
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    await cliente(`/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`, {});
    await cliente("/api/admin/entrar", entrar);

    const { json, texto } = await cliente("/api/admin/painel?dias=7");
    expect(json.base.total).toMatchObject({ pj: 2088, ei: 573, mei: 104 });
    expect(json.negocio).toMatchObject({ creditos_vendidos: 500, empresas_entregues: 1, contas: 1 });
    expect(json.negocio.por_dia).toHaveLength(7);
    expect(texto).not.toMatch(/EMPRESA \d|@a\.com|\d{14}/);

    const filtrado = await cliente("/api/admin/painel?setor=56");
    expect(filtrado.json.base.total).toMatchObject({ pj: 232, ei: 179, mei: 39 });
    const csv = await cliente("/api/admin/exportar?tabela=cidades&setor=56");
    expect(csv.texto).toContain("codigo;nome;pj;ei;mei");
    expect(csv.texto).toContain("7107;São Paulo;");
  });
});

describe("respostas calculadas", () => {
  it.each([
    ["como baixo a planilha em excel?", "/compras"],
    ["vocês vendem MEI?", "setor=56"],
    ["o pix é de verdade?", "/creditos"],
    ["quero tirar minha empresa da base", "/privacidade"],
    ["já tenho uma lista de clientes, como não comprar repetido?", "/minha-base"],
  ])("%s", async (mensagem, destino) => {
    const { cliente } = montar();
    const r = await cliente("/v1/ia/mensagens", { mensagem });
    expect(r.json.acoes[0].href).toContain(destino);
  });

});
