import { compactar } from "@infotech/core";
import { describe, expect, it } from "vitest";
import { baixar, CODIGO_ADMIN, EMAIL_ADMIN, item, montar, pedido, VERSAO } from "./apoio.js";

/* Linhas de SP em fixtures/pacote: 1, 3 e 6 são empresas comuns; 4 é pessoa natural (2135). */

type Nav = ReturnType<ReturnType<typeof montar>["navegador"]>;

async function entrarAdmin(nav: Nav) {
  const r = await nav("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
  expect(r.status).toBe(200);
  return r;
}

const previa = (nav: Nav, linhas: number[], extra = "", headers: Record<string, string> = {}) =>
  nav("/api/previa?uf=SP&l=" + encodeURIComponent(compactar(linhas)) + extra, undefined, headers);

const auditoria = (m: ReturnType<typeof montar>) =>
  m.banco.sql.prepare("SELECT por, acao, para FROM admin_auditoria ORDER BY id").all() as Array<{ por: string; acao: string; para: string }>;

type E = { linha: number; nome: string; aberto?: string; razao?: string | null; fantasia?: string | null; cnpj: string };
const porLinha = (empresas: E[]) => new Map<number, E>(empresas.map((e) => [e.linha, e]));

describe("nomes sem máscara", () => {
  it("visitante continua vendo só o nome parcial, mesmo pedindo mais de cinco linhas ou mandando admin=1", async () => {
    const m = montar();
    const r = await previa(m.cliente, [1, 3, 4, 6, 7, 8, 9], "&admin=1");
    expect(r.json.admin).toBe(false);
    expect(r.json.empresas).toHaveLength(5);
    for (const e of r.json.empresas as E[]) {
      expect(e.aberto).toBeUndefined();
      expect(e.razao).toBeUndefined();
    }
    expect(r.json.empresas[0].nome).toContain("•");
  });

  it("cookie de admin inventado não abre nome nenhum", async () => {
    const m = montar();
    const r = await previa(m.cliente, [1, 3], "", { cookie: "gm_admin=" + "a".repeat(64) });
    expect(r.json.admin).toBe(false);
    expect(r.json.empresas[0].nome).toContain("•");
  });

  it("admin logado vê razão social e nome fantasia, e o empresário individual continua sem nome", async () => {
    const m = montar();
    const admin = m.navegador();
    const login = await entrarAdmin(admin);
    const cookie = login.resposta.headers.getSetCookie().find((c) => c.startsWith("gm_admin="))!;
    // O cookie do admin chega também ao site público e às compras.
    expect(cookie).toMatch(/Path=\/api(;|$)/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(Number(/Max-Age=(\d+)/.exec(cookie)![1])).toBeLessThanOrEqual(12 * 3600);

    const anon = await previa(m.cliente, [1, 3, 4, 6]);
    const r = await previa(admin, [1, 3, 4, 6, 7, 8, 9]);
    expect(r.json.admin).toBe(true);
    expect(r.json.empresas).toHaveLength(7);
    const mapa = porLinha(r.json.empresas);
    const e1 = mapa.get(1)!;
    expect(e1.aberto).toBe("admin");
    expect(e1.nome).not.toContain("•");
    expect(e1.nome).not.toBe(anon.json.empresas[0].nome);
    expect(e1.razao || e1.fantasia).toBeTruthy();
    // CNPJ e rua continuam parciais na prévia.
    expect(e1.cnpj).toContain("•");
    const pn = mapa.get(4)!;
    expect(pn.nome).toBe("Empresário individual");
    expect(pn.aberto).toBeUndefined();
    expect(pn.razao).toBeUndefined();

    const registros = auditoria(m).filter((a) => a.acao === "nomes.ver");
    expect(registros).toHaveLength(1);
    expect(JSON.parse(registros[0]!.para)).toMatchObject({ consultas: 1, empresas: 7, abertos: 6, ufs: ["SP"] });
    expect(registros[0]!.para).not.toContain(e1.nome);
  });

  it("admin que sai volta a ver o nome parcial", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    await admin("/api/admin/sair", {});
    const r = await previa(admin, [1]);
    expect(r.json.admin).toBe(false);
    expect(r.json.empresas[0].nome).toContain("•");
  });

  it("cliente vê sem máscara só as empresas que ele mesmo comprou", async () => {
    const m = montar();
    const comprador = m.navegador();
    const compra = await comprador("/v1/compras", pedido([item([1])]));
    expect(compra.status).toBe(200);

    const r = await previa(comprador, [1, 3, 4, 6, 7, 8, 9]);
    expect(r.json.admin).toBe(false);
    expect(r.json.empresas).toHaveLength(7);
    const mapa = porLinha(r.json.empresas);
    expect(mapa.get(1)!.aberto).toBe("compra");
    expect(mapa.get(1)!.nome).not.toContain("•");
    for (const l of [3, 6, 7, 8, 9]) expect(mapa.get(l)!.nome).toContain("•");
    expect(mapa.get(4)!.nome).toBe("Empresário individual");

    // Outro navegador, que não comprou, não vê o nome.
    const outro = await previa(m.navegador(), [1]);
    expect(outro.json.empresas[0].nome).toContain("•");
    expect(auditoria(m).filter((a) => a.acao === "nomes.ver")).toHaveLength(0);
  });
});

describe("nomes sem máscara: empresário individual comprado", () => {
  it("mesmo comprado, o empresário individual continua aparecendo como 'Empresário individual'", async () => {
    const m = montar();
    const comprador = m.navegador();
    expect((await comprador("/v1/compras", pedido([item([4])]))).status).toBe(200);
    const r = await previa(comprador, [4]);
    expect(r.json.empresas[0].nome).toBe("Empresário individual");
    expect(r.json.empresas[0].aberto).toBeUndefined();
    expect(r.json.empresas[0].razao).toBeUndefined();
  });

  it("admin sem conta de cliente consegue comprar quando o login por e-mail é obrigatório", async () => {
    const m = montar({ EMAIL_PROVIDER: "brevo", EMAIL_API_KEY: "x", EMAIL_FROM: "a@b.c" });
    const comum = await m.navegador()("/v1/compras", pedido([item([1])]));
    expect(comum.status).toBe(401);
    const admin = m.navegador();
    await entrarAdmin(admin);
    const r = await admin("/v1/compras", pedido([item([1])]));
    expect(r.status).toBe(200);
    expect(r.json.compra.creditos).toBe(0);
  });
});

describe("admin sem limite de crédito", () => {
  it("compra sem debitar e sem ser barrado por falta de saldo, e registra na auditoria", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    await admin("/v1/carteira");
    await admin("/v1/compras", pedido([item([9])], "abrir-conta"));
    m.banco.sql.exec("UPDATE credito_lote SET restante = 0");

    expect((await admin("/v1/carteira")).json.admin).toBe(true);
    const orc = await admin("/v1/compras/orcamento", { versao: VERSAO, itens: [item([1, 3, 6])] });
    expect(orc.json).toMatchObject({ admin: true, creditos: 0, empresas: 3 });

    const compra = await admin("/v1/compras", pedido([item([1, 3, 6])]));
    expect(compra.status).toBe(200);
    expect(compra.json.compra.creditos).toBe(0);
    expect(m.banco.sql.prepare("SELECT COUNT(*) AS n FROM ledger WHERE tipo = 'debito'").get()).toEqual({ n: 0 });

    const arquivo = await baixar(admin, compra.json.compra.id);
    expect(arquivo.empresas).toHaveLength(3);

    const reg = auditoria(m).filter((a) => a.acao === "compra.admin");
    expect(reg.length).toBeGreaterThanOrEqual(1);
    const para = JSON.parse(reg.at(-1)!.para);
    expect(para).toMatchObject({ compra: compra.json.compra.id, empresas: 3 });
    expect(para.creditos_nao_cobrados).toBeGreaterThan(0);
  });

  it("cliente comum continua pagando e sendo barrado sem saldo", async () => {
    const m = montar();
    const cliente = m.navegador();
    await cliente("/v1/compras", pedido([item([9])], "abrir-conta"));
    m.banco.sql.exec("UPDATE credito_lote SET restante = 0");
    const r = await cliente("/v1/compras", pedido([item([3, 6])], "segunda-01"));
    expect(r.status).toBe(402);
    expect((await cliente("/v1/carteira")).json.admin).toBe(false);
  });
});

describe("condições do revisor", () => {
  it("apelidos /api/v1 levam o cookie do admin às compras e à carteira, que ficam fora de /v1 para o cookie", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    expect((await admin("/api/v1/carteira")).json.admin).toBe(true);
    const orc = await admin("/api/v1/compras/orcamento", { versao: VERSAO, itens: [item([1, 3])] });
    expect(orc.json).toMatchObject({ admin: true, creditos: 0 });
    const compra = await admin("/api/v1/compras", pedido([item([1, 3])]));
    expect(compra.status).toBe(200);
    expect(compra.json.compra).toMatchObject({ creditos: 0, tipo: "admin" });
    // O caminho /v1 continua igual para clientes.
    expect((await m.navegador()("/v1/carteira")).json.admin).toBe(false);
    expect((await m.navegador()("/api/v1/outra")).status).toBe(404);
  });

  it("sessão do admin aberta há mais de 12 horas não vale mais", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    m.banco.sql.exec("UPDATE admin_sessao SET criada_em = criada_em - 13 * 3600");
    const r = await previa(admin, [1]);
    expect(r.json.admin).toBe(false);
    expect(r.json.empresas[0].nome).toContain("•");
  });

  it("nomes.ver vira uma linha por admin a cada 10 minutos", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    for (let i = 0; i < 5; i++) await previa(admin, [1, 3, 6]);
    let reg = auditoria(m).filter((a) => a.acao === "nomes.ver");
    expect(reg).toHaveLength(1);
    expect(JSON.parse(reg[0]!.para)).toMatchObject({ consultas: 5, empresas: 15, abertos: 15 });
    // Passada a janela, abre uma linha nova.
    m.banco.sql.exec("UPDATE admin_auditoria SET em = em - 601 WHERE acao = 'nomes.ver'");
    await previa(admin, [1]);
    reg = auditoria(m).filter((a) => a.acao === "nomes.ver");
    expect(reg).toHaveLength(2);
  });

  it("cliente que comprou a empresa X vê Y mascarada, mesmo na mesma UF e no mesmo filtro", async () => {
    const m = montar();
    const comprador = m.navegador();
    expect((await comprador("/v1/compras", pedido([item([1])]))).status).toBe(200);
    const filtro = "&dv=56&setor=5611201";
    const r = await previa(comprador, [3, 6], filtro);
    expect(r.json.empresas).toHaveLength(2);
    for (const e of r.json.empresas as E[]) {
      expect(e.nome).toContain("•");
      expect(e.aberto).toBeUndefined();
      expect(e.razao).toBeUndefined();
      expect(e.fantasia).toBeUndefined();
    }
    const so = await previa(comprador, [3], filtro);
    expect(so.json.empresas[0].nome).toContain("•");
    const x = await previa(comprador, [1, 3], filtro);
    const mapa = porLinha(x.json.empresas);
    expect(mapa.get(1)!.aberto).toBe("compra");
    expect(mapa.get(3)!.nome).toContain("•");
  });

  it("prévia responde sem cache e variando pelo cookie, para visitante, cliente e admin", async () => {
    const m = montar();
    const admin = m.navegador();
    await entrarAdmin(admin);
    for (const nav of [m.cliente, admin]) {
      const r = await previa(nav, [1, 3]);
      expect(r.resposta.headers.get("cache-control")).toBe("private, no-store");
      expect(r.resposta.headers.get("vary")).toBe("Cookie");
    }
  });

  it("compra do admin aparece como tipo admin no histórico e fica fora das métricas de compras e créditos", async () => {
    const m = montar();
    const cliente = m.navegador();
    expect((await cliente("/v1/compras", pedido([item([6])]))).status).toBe(200);
    const admin = m.navegador();
    await entrarAdmin(admin);
    const compra = await admin("/api/v1/compras", pedido([item([1, 3])]));
    expect(compra.status).toBe(200);
    const hist = await admin("/v1/compras");
    expect(hist.json.compras.map((c: { tipo: string }) => c.tipo)).toEqual(["admin"]);
    const histCliente = await cliente("/v1/compras");
    expect(histCliente.json.compras.map((c: { tipo: string }) => c.tipo)).toEqual(["cliente"]);

    const painel = await admin("/api/admin/painel");
    expect(painel.status).toBe(200);
    const texto = JSON.stringify(painel.json);
    expect(texto).toContain('"compras":1');
  });
});
