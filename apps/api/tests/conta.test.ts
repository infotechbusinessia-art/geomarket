import { afterEach, describe, expect, it, vi } from "vitest";
import { item, montar, pedido } from "./apoio.js";

const EMAIL = { EMAIL_PROVIDER: "brevo", EMAIL_API_KEY: "chave", EMAIL_FROM: "geo@exemplo.com" };

/** Troca o fetch global por uma caixa de entrada e devolve o último código recebido. */
function caixaDeEntrada() {
  const mensagens: Array<{ to: Array<{ email: string }>; textContent: string }> = [];
  vi.stubGlobal("fetch", async (_: string, r: RequestInit) => {
    mensagens.push(JSON.parse(String(r.body)));
    return new Response("{}", { status: 201 });
  });
  return { mensagens, codigo: () => mensagens.at(-1)!.textContent.match(/\d{6}/)![0] };
}
afterEach(() => vi.unstubAllGlobals());

describe("entrada por e-mail", () => {
  it("só abre conta e dá o bônus depois do código, e uma vez só", async () => {
    const { codigo, mensagens } = caixaDeEntrada();
    const { cliente, navegador } = montar(EMAIL);
    const semLogin = await cliente("/v1/compras", pedido([item([1])]));
    expect(semLogin.status).toBe(401);
    expect(semLogin.json.entrar).toBe(true);

    await cliente("/v1/entrar/codigo", { email: " Ana@Exemplo.com " });
    expect(mensagens[0]!.to).toEqual([{ email: "ana@exemplo.com" }]);
    expect((await cliente("/v1/entrar", { email: "ana@exemplo.com", codigo: codigo() })).json.email).toBe("ana@exemplo.com");
    expect((await cliente("/v1/compras", pedido([item([1])]))).json.saldo).toBe(24);

    const celular = navegador();
    await celular("/v1/entrar/codigo", { email: "ana@exemplo.com" });
    await celular("/v1/entrar", { email: "ana@exemplo.com", codigo: codigo() });
    expect((await celular("/v1/carteira")).json.saldo).toBe(24);
    expect((await celular("/v1/compras")).json.compras).toHaveLength(1);
    await celular("/v1/sair", {});
    expect((await celular("/v1/compras")).json.compras).toEqual([]);
  });

  it("código errado, vencido, repetido ou testado demais não entra", async () => {
    const { codigo } = caixaDeEntrada();
    const { cliente, banco } = montar(EMAIL);
    const entrar = (c: string) => cliente("/v1/entrar", { email: "a@b.com", codigo: c }).then((r) => r.status);
    await cliente("/v1/entrar/codigo", { email: "a@b.com" });
    const certo = codigo();
    const errado = certo === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await entrar(errado)).toBe(401);
    expect(await entrar(certo)).toBe(401);
    await cliente("/v1/entrar/codigo", { email: "a@b.com" });
    banco.sql.exec("UPDATE login_codigo SET expira_em = 1");
    expect(await entrar(codigo())).toBe(401);
  });

  it("manda no máximo três códigos por hora", async () => {
    const { mensagens } = caixaDeEntrada();
    const { cliente } = montar(EMAIL);
    const status = [];
    for (let i = 0; i < 4; i++) status.push((await cliente("/v1/entrar/codigo", { email: "a@b.com" })).status);
    expect(status).toEqual([200, 200, 200, 429]);
    expect(mensagens).toHaveLength(3);
  });

  it("leva para a conta do e-mail o que foi comprado antes, sem somar outro bônus", async () => {
    const { codigo } = caixaDeEntrada();
    const { cliente, navegador, env, banco } = montar();
    await cliente("/v1/compras", pedido([item([1])]));
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    await cliente(`/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`, {});
    Object.assign(env, EMAIL);

    const outro = navegador();
    await outro("/v1/entrar/codigo", { email: "ana@exemplo.com" });
    await outro("/v1/entrar", { email: "ana@exemplo.com", codigo: codigo() });
    await outro("/v1/compras", pedido([item([3])]));

    await cliente("/v1/entrar/codigo", { email: "ana@exemplo.com" });
    await cliente("/v1/entrar", { email: "ana@exemplo.com", codigo: codigo() });
    expect((await cliente("/v1/compras")).json.compras).toHaveLength(2);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(24 + 500);
    expect(banco.sql.prepare("SELECT COUNT(DISTINCT seq) AS n FROM pedido").get()).toEqual({ n: 2 });
  });
});

describe("sem envio de e-mail", () => {
  it("a conta é do aparelho e o código pessoal abre a mesma conta em outro", async () => {
    const { cliente, navegador } = montar();
    expect((await cliente("/v1/conta")).json).toMatchObject({ login: "aparelho", aberta: false });
    expect((await cliente("/v1/entrar/codigo", { email: "a@b.com" })).status).toBe(503);
    await cliente("/v1/compras", pedido([item([1])]));
    const { codigo } = (await cliente("/v1/conta/codigo-pessoal", {})).json;
    expect(codigo).toMatch(/^([2-9A-Z]{5}-){3}[2-9A-Z]{5}$/);

    const celular = navegador();
    expect((await celular("/v1/entrar/codigo-pessoal", { codigo: "AAAAA-AAAAA-AAAAA-AAAAA" })).status).toBe(401);
    expect((await celular("/v1/entrar/codigo-pessoal", { codigo: codigo.toLowerCase().replaceAll("-", " ") })).status).toBe(200);
    expect((await celular("/v1/compras")).json.compras).toHaveLength(1);

    await cliente("/v1/conta/codigo-pessoal", {});
    expect((await navegador()("/v1/entrar/codigo-pessoal", { codigo })).status).toBe(401);
  });
});

describe("Turnstile", () => {
  it("só é exigido quando configurado", async () => {
    const { cliente } = montar({ TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k" });
    vi.stubGlobal("fetch", async (_: string, r: RequestInit) =>
      Response.json({ success: JSON.parse(String(r.body)).response === "ok" }),
    );
    expect((await cliente("/v1/conta")).json.turnstile).toBe("k");
    expect((await cliente("/v1/optout", { cnpj: "20000036000182" })).status).toBe(403);
    expect((await cliente("/v1/optout", { cnpj: "20000036000182", pessoa: "ok" })).status).toBe(200);
  });
});
