import { readFileSync } from "node:fs";
import { compactar, validateCnpj } from "@infotech/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lerRegistros } from "../src/dados/registros.js";
import { limparExcesso, limpo } from "../src/enriquecimento/lote.js";
import { BancoMedido } from "../src/db/medido.js";
import { CODIGO_ADMIN, EMAIL_ADMIN, item, montar, pedido, VERSAO } from "./apoio.js";

/* Linhas de SP em fixtures/pacote: 1, 3 e 6 são empresas comuns; 4 é pessoa natural. */

const ROBO_TOKEN = "segredo-dos-robos-com-24-letras";
const robo = { authorization: `Bearer ${ROBO_TOKEN}` };
const EM = 1_790_000_000;
type Extra = Record<string, unknown>;

const frente = (f: string, extra: Extra = {}) => ({ frente: f, estado: "achou", fonte: "site", em: EM, ...extra });

/** Lote com as empresas das linhas pedidas, como o robô monta. */
async function lote(m: ReturnType<typeof montar>, linhas: number[], extra: Extra = {}) {
  const registros = await lerRegistros(m.env, VERSAO, "SP", linhas);
  return {
    versao: VERSAO,
    empresas: registros.map((r) => ({
      cnpj: r.cnpj, linha: r.linha, uf: "SP", municipio: r.municipio, cnae: r.cnae, nome: r.fantasia || r.razao, pn: r.pn,
      frentes: [frente("A", { estado: "nao_achou", fonte: "ceis+cnep" })], sancao: false, divida: null, ...extra,
    })),
  }; // prettier-ignore
}

async function comAdmin(linhas = [1, 3, 6], extra: Extra = {}) {
  const m = montar({ ROBO_TOKEN });
  const corpo = await lote(m, linhas, extra);
  const r = await m.navegador()("/api/robos/enriquecimento", corpo, robo);
  const admin = m.navegador();
  await admin("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });
  const auditoria = () => m.banco.sql.prepare("SELECT por, acao, de, para FROM admin_auditoria ORDER BY id").all() as Array<{ por: string; acao: string; de: string; para: string }>;
  return { ...m, corpo, r, admin, auditoria };
}
const CNPJ = "20000036000182";
afterEach(() => vi.restoreAllMocks());

const ROTAS: Array<[rota: string, corpo: unknown, teto: number, acao: string]> = [
  ["/api/admin/empresas", undefined, 30, "empresas.buscar"],
  ["/api/admin/empresas/resumo", undefined, 10, "empresas.resumo"],
  ["/api/admin/empresas/exportar", undefined, 3, "empresas.exportar"],
  [`/api/admin/empresas/${CNPJ}`, undefined, 30, "empresas.ver"],
  [`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: 0 }, 20, "empresas.subtipo"],
  [`/api/admin/empresas/${CNPJ}/reprocessar`, {}, 10, "empresas.reprocessar"],
  ["/api/admin/subtipo/testar", { nome: "PIZZARIA DO ZE", cnae: "5611201" }, 30, "subtipo.testar"],
  ["/api/admin/execucoes", undefined, 10, "execucoes.ver"],
  ["/api/admin/auditoria", undefined, 10, "auditoria.ver"],
];

describe("acesso às rotas de empresa do admin", () => {
  it.each(ROTAS)("%s: 401 sem sessão, 403 para comprador, e registra o uso pelo admin", async (rota, corpo, _, acao) => {
    const m = await comAdmin();
    const visitante = m.navegador();
    expect((await visitante(rota, corpo)).status).toBe(401);
    await visitante("/v1/compras", pedido([item([1])]));
    const negado = await visitante(rota, corpo);
    expect(negado.status).toBe(403);
    expect(negado.texto).not.toContain("20000036");
    expect(m.auditoria()).toEqual([]);

    expect((await m.admin(rota, corpo)).status).toBe(200);
    expect(m.auditoria()).toMatchObject([{ por: EMAIL_ADMIN, acao }]);
  });

  it.each(ROTAS)("%s: tem teto por minuto, por endereço de rede e por sessão", async (rota, corpo, teto) => {
    const m = await comAdmin([1]);
    const status: number[] = [];
    // Muda o CNPJ e o IP a cada pedido: a conta é da rota e da sessão.
    for (let i = 0; i <= teto; i++) {
      const outra = rota.replace(CNPJ, i % 2 ? CNPJ : "20000036000183");
      status.push((await m.admin(outra, corpo, { "cf-connecting-ip": `10.0.0.${i}` })).status);
    }
    expect(status.slice(0, teto)).not.toContain(429);
    expect(status.at(-1)).toBe(429);
  });

  it.each(ROTAS)("%s: sem auditoria, o dado não sai e nada muda", async (rota, corpo) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const m = await comAdmin();
    m.banco.sql.exec("DROP TABLE admin_auditoria; CREATE TABLE admin_auditoria (id INTEGER PRIMARY KEY, acao TEXT, em INTEGER, por TEXT, de TEXT, para TEXT CHECK (0))");
    const r = await m.admin(rota, corpo);
    expect(r.status).toBe(503);
    expect(r.texto).not.toMatch(/EMPRESA|20000036/);
    expect(m.banco.sql.prepare("SELECT COUNT(*) AS n FROM subtipo_correcao").get()).toEqual({ n: 0 });
    expect(m.banco.sql.prepare("SELECT COUNT(*) AS n FROM enriquecimento_pedido").get()).toEqual({ n: 0 });
  });

  it("o painel, os botões e a remoção também ficam registrados, sem o CNPJ de quem saiu", async () => {
    const { admin, auditoria } = await comAdmin();
    await admin("/api/admin/painel?uf=SP");
    await admin("/api/admin/resumo");
    await admin("/api/admin/exportar?tabela=uf");
    await admin("/api/admin/controle", { chave: "ia", valor: false });
    await admin("/api/admin/optout", { cnpj: CNPJ });
    const a = auditoria();
    expect(a.map((x) => x.acao)).toEqual(["painel.ver", "resumo.ver", "painel.exportar", "controle", "optout"]);
    expect(JSON.parse(a[3]!.para)).toEqual({ chave: "ia", valor: "0" });
    expect(a[4]!.para).toContain("20.•••.•••/0001-••");
    expect(JSON.stringify(a)).not.toContain(CNPJ);
  });
});

describe("lista e filtros do admin", () => {
  const buscar = async (admin: Awaited<ReturnType<typeof comAdmin>>["admin"], q = "") => (await admin(`/api/admin/empresas?${q}`)).json;

  it("acha por CNPJ e por começo do nome, e filtra", async () => {
    const m = await comAdmin([1, 3, 6]);
    expect((await buscar(m.admin)).empresas).toHaveLength(3);
    const um = await buscar(m.admin, "q=20.000.036/0001-82");
    expect(um.empresas).toMatchObject([{ cnpj: CNPJ, uf: "SP", cidade: "Campinas", sancao: "nao", divida: "nao_verificado", site: null }]);
    expect((await buscar(m.admin, "q=casa")).empresas.map((e: { nome: string }) => e.nome)).toContain("CASA 36");
    expect((await buscar(m.admin, "q=nada+assim")).empresas).toEqual([]);

    const casos: Array<[string, number]> = [
      ["uf=RJ", 0], ["uf=SP&municipio=3509502", 3], ["subtipo=0", 3], ["uf=SP&subtipo=0", 3], ["revisar=1", 3], ["conf_min=60", 0], ["conf_max=59", 3],
      ["frente=A", 3], ["frente=A&estado=nao_achou", 3], ["frente=A&estado=achou", 0], ["frente=C&estado=nao_verificada", 3], ["grupo=alimentacao", 0],
      ["site=nao", 3], ["site=sim", 0], ["cardapio=sim", 0], ["sancao=nao", 3], ["sancao=nao_verificado", 0], ["divida=nao_verificado", 3],
      ["nota_min=4", 0], ["desde=2020-01-01", 3], ["desde=2090-01-01", 0], ["ordem=nome", 3],
    ]; // prettier-ignore
    for (const [q, n] of casos) expect([q, (await buscar(m.admin, q)).empresas.length]).toEqual([q, n]);
  });

  it.each(["uf=sp", "subtipo=999", "grupo=x", "conf_min=a", "frente=Z", "estado=achou", "frente=A&estado=x", "sancao=talvez", "nota_min=x", "desde=ontem", "ordem=x", "cursor=x", "q=a", "municipio=1 OR 1=1"])(
    "recusa filtro inválido: %s",
    async (q) => {
      const m = await comAdmin([1]);
      expect((await m.admin(`/api/admin/empresas?${q}`)).status).toBe(400);
    },
  );

  it("pagina de 50 em 50 sem repetir nem pular, nas duas ordens", async () => {
    const m = await comAdmin([1]);
    const sql = m.banco.sql.prepare(
      "INSERT INTO enriquecimento (cnpj, versao, linha, uf, municipio, cnae, nome, nome_busca, site, atualizado_em) VALUES (?, '2026-11', 0, 'SP', 3509502, '5611201', ?, ?, ?, ?)",
    );
    // Muitas com a mesma data e o mesmo nome: o desempate é o CNPJ.
    for (let i = 0; i < 120; i++) sql.run(`T${String(i).padStart(13, "0")}`, "X", `NOME ${i % 7}`, i % 2 ? "https://a.com" : null, EM + (i % 5));
    for (const [q, total] of [["", 121], ["ordem=nome", 121], ["site=sim", 60], ["uf=SP&subtipo=0", 121]] as const) {
      const vistos: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const r = (await buscar(m.admin, `${q}&cursor=${encodeURIComponent(cursor)}`)) as { empresas: { cnpj: string }[]; cursor: string | null };
        vistos.push(...r.empresas.map((e) => e.cnpj));
        cursor = r.cursor;
      }
      expect([q, vistos.length, new Set(vistos).size]).toEqual([q, total, total]);
    }
  });

  it("um filtro raro não lê a tabela inteira: devolve o que achou e segue pelo cursor", async () => {
    const m = await comAdmin([1]);
    m.banco.sql.exec(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 5999)
      INSERT INTO enriquecimento (cnpj, versao, linha, uf, municipio, cnae, nome, nome_busca, site, atualizado_em)
      SELECT printf('T%013d', i), '2026-11', 0, 'RJ', 1, '5611201', 'X', 'X', CASE WHEN i = 5990 THEN 'https://a.com' END, ${EM + 9000} - i FROM n`);
    const a = await buscar(m.admin, "site=sim");
    expect(a).toMatchObject({ empresas: [], parcial: true });
    const b = await buscar(m.admin, `site=sim&cursor=${encodeURIComponent(a.cursor)}`);
    expect(b.empresas).toHaveLength(1);
    expect(b.cursor).toBeNull();
  });

  it("exporta o filtro em CSV, sem contato, e o resumo soma a cobertura", async () => {
    const m = await comAdmin([1, 3, 6]);
    const csv = await m.admin("/api/admin/empresas/exportar?uf=SP");
    expect(csv.texto.split("\r\n")).toHaveLength(5);
    expect(csv.texto).toContain("Não verificado");
    expect(csv.texto).not.toMatch(/@|\(11\)|DAS FLORES/);
    const { json } = await m.admin("/api/admin/empresas/resumo");
    expect(json.total).toMatchObject({ total: 3, revisar: 3, A: 3, B: 0, sancao: 0, sancao_nao_verificada: 0 });
    expect(json.por_uf).toMatchObject([{ uf: "SP", total: 3 }]);
    expect(json.por_subtipo).toMatchObject([{ id: 0, nome: "Não identificado" }]);
  });
});

describe("detalhe, correção e reprocessamento", () => {
  const completa = {
    site: "https://empresa.com.br/", cardapio_url: "https://empresa.com.br/cardapio", cardapio_itens: 2, preco_faixa: 2, nota: 4.4, avaliacoes: 120,
    frentes: [
      frente("B", { url: "https://empresa.com.br/", dados: { instagram: "https://instagram.com/casa", whatsapp: "11987654321" } }),
      frente("C", {
        url: "https://empresa.com.br/cardapio", em: EM + 10,
        dados: { resumo: "Padaria. Fale com Ana, CPF 123.456.789-09, ana@casa.com ou (11) 98765-4321", cardapio: { itens: [{ n: "Pão", p: 1.5 }, { n: "Bolo" }] } },
      }),
      frente("D", { estado: "pendente", fonte: "tavily", motivo: "fonte parada: tavily" }),
    ],
  }; // prettier-ignore

  it("mostra tudo da empresa, com fonte, data e motivo, e nunca troca 'não verificado' por 'sem sanção'", async () => {
    const m = await comAdmin([1], completa);
    const { json, texto } = await m.admin(`/api/admin/empresas/${CNPJ}`);
    expect(json).toMatchObject({
      cnpj: CNPJ, cidade: "Campinas", sancao: "nao_verificado", divida: "nao_verificado", nota: 4.4, avaliacoes: 120, base: VERSAO,
      cardapio: { url: "https://empresa.com.br/cardapio", itens: 2, faixa: 2 },
      cadastro: { razao: "EMPRESA 10036 LTDA", email: "contato@empresa1x36.com.br", telefones: ["1125642687"] },
    }); // prettier-ignore
    expect(json.frentes.map((f: { frente: string; estado: string }) => [f.frente, f.estado])).toEqual([["A", "nao_verificada"], ["B", "achou"], ["C", "achou"], ["D", "pendente"]]);
    expect(json.frentes[2]).toMatchObject({ endereco: "https://empresa.com.br/cardapio", em: EM + 10, dados: { cardapio: { itens: [{ n: "Pão", p: 1.5 }, { n: "Bolo" }] } } });
    expect(json.frentes[3].motivo).toBe("fonte parada: tavily");
    expect(json.subtipo).toMatchObject({ revisar: true, evidencias: expect.any(Array), permitidos: expect.any(Array) });
    expect(texto).not.toMatch(/123\.456|ana@casa|98765|whatsapp/);
    expect(JSON.parse(m.auditoria().at(-1)!.para)).toEqual({ cnpj: CNPJ, achou: true });
  });

  it("base trocada ou empresa que virou pessoa natural não mostra cadastro de ninguém", async () => {
    const m = await comAdmin([1]);
    m.banco.sql.exec("UPDATE enriquecimento SET linha = 3");
    expect((await m.admin(`/api/admin/empresas/${CNPJ}`)).json).toMatchObject({ cadastro: null, cadastro_indisponivel: expect.stringContaining("base mudou") });
    m.banco.sql.exec("UPDATE enriquecimento SET versao = '2026-10'");
    expect((await m.admin(`/api/admin/empresas/${CNPJ}`)).json.cadastro).toBeNull();
    const [pn] = await lerRegistros(m.env, VERSAO, "SP", [4]);
    m.banco.sql.prepare("UPDATE enriquecimento SET cnpj = ?, linha = 4, versao = ?").run(pn!.cnpj, VERSAO);
    const r = await m.admin(`/api/admin/empresas/${pn!.cnpj}`);
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: "Empresa não encontrada no enriquecimento." });
  });

  it("a correção vence o robô, vai para as pendências e pode ser desfeita", async () => {
    const m = await comAdmin([1]);
    const { json } = await m.admin(`/api/admin/empresas/${CNPJ}`);
    const tipo = json.subtipo.permitidos[1].id;
    expect((await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: 136 })).status).toBe(400);
    expect((await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: "1" })).status).toBe(400);
    expect((await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: tipo })).json.subtipo).toMatchObject({ id: tipo, confianca: 100, origem: "admin" });
    expect((await m.cliente("/api/robos/pendencias", undefined, robo)).json.correcoes).toEqual([{ cnpj: CNPJ, subtipo: tipo }]);

    // O robô manda outro tipo, mais novo: continua valendo o do admin.
    await m.cliente("/api/robos/enriquecimento", await lote(m, [1], { subtipo: { id: json.subtipo.permitidos[0].id, conf: 90, origem: "site" }, frentes: [frente("C", { em: EM + 50 })] }), robo);
    const depois = (await m.admin(`/api/admin/empresas/${CNPJ}`)).json;
    expect(depois.subtipo).toMatchObject({ id: tipo, confianca: 100, origem: "admin", revisar: false, correcao: { por: EMAIL_ADMIN } });
    expect(depois.atualizado_em).toBe(EM + 50);

    await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: null });
    expect((await m.cliente("/api/robos/pendencias", undefined, robo)).json.correcoes).toEqual([]);
    const a = m.auditoria().filter((x) => x.acao === "empresas.subtipo");
    expect(a.map((x) => JSON.parse(x.de).origem)).toEqual(["", "admin"]);
  });

  it("o pedido de reprocessar fica pendente até chegar um resultado mais novo", async () => {
    const m = await comAdmin([1]);
    await m.admin(`/api/admin/empresas/${CNPJ}/reprocessar`, {});
    const pendentes = async () => (await m.cliente("/api/robos/pendencias", undefined, robo)).json.pedidos;
    expect(await pendentes()).toEqual([{ cnpj: CNPJ, uf: "SP" }]);
    await m.cliente("/api/robos/enriquecimento", await lote(m, [1]), robo);
    expect(await pendentes()).toHaveLength(1);
    m.banco.sql.exec(`UPDATE enriquecimento_pedido SET em = ${EM + 5}`);
    await m.cliente("/api/robos/enriquecimento", await lote(m, [1], { frentes: [frente("B", { em: EM + 6 })] }), robo);
    expect(await pendentes()).toEqual([]);
  });

  it("testa um nome sem gravar o que foi digitado", async () => {
    const m = await comAdmin([1]);
    const r = await m.admin("/api/admin/subtipo/testar", { nome: "PIZZARIA BELLA 123.456.789-09 LTDA", cnae: "5611201" });
    expect(r.json).toMatchObject({ nome: "Pizzaria", aparece_no_filtro: true });
    expect(r.texto).not.toContain("123");
    expect(JSON.stringify(m.auditoria())).not.toMatch(/BELLA|123/);
    expect((await m.admin("/api/admin/subtipo/testar", { nome: "X", cnae: "56" })).status).toBe(400);
  });
});

describe("lote dos robôs", () => {
  it("exige o segredo nas três rotas", async () => {
    const { cliente } = montar({ ROBO_TOKEN });
    for (const [rota, corpo] of [["enriquecimento", {}], ["execucao", {}], ["pendencias", undefined]] as const) {
      expect((await cliente(`/api/robos/${rota}`, corpo)).status).toBe(401);
    }
  });

  it("recusa pessoa natural, MEI, CNPJ errado e quem pediu remoção; aceita CNPJ com letras", async () => {
    const m = montar({ ROBO_TOKEN });
    await m.cliente("/v1/optout", { cnpj: CNPJ });
    const { versao, empresas } = await lote(m, [1, 3, 4, 6]);
    const [saiu, a, pn, b] = empresas as unknown as [Extra, Extra, Extra, Extra];
    const letras = "12ABC34501DE35";
    expect(validateCnpj(letras)).toBe(true);
    const { pn: _, ...semDizer } = b;
    const r = await m.cliente(
      "/api/robos/enriquecimento",
      { versao, empresas: [saiu, { ...a, mei: true }, pn, semDizer, { ...b, cnpj: "11111111111111" }, { ...b, cnpj: letras }] },
      robo,
    );
    expect(r.json.gravadas).toBe(1);
    expect(r.json.recusadas.map((x: { motivo: string }) => x.motivo).sort()).toEqual(["cnpj_invalido", "mei", "pediu_remocao", "pessoa_natural", "pessoa_natural"]);
    expect(m.banco.sql.prepare("SELECT cnpj FROM enriquecimento").all()).toEqual([{ cnpj: letras }]);
  });

  it("aceita o lote que o robô monta de verdade", async () => {
    // Gerado por tests/geomarket/test_envio.py, que confere se o robô continua montando igual.
    const m = await comAdmin([3]);
    const lote = JSON.parse(readFileSync(new URL("../../../fixtures/robos/lote.json", import.meta.url).pathname, "utf8"));
    expect((await m.cliente("/api/robos/enriquecimento", lote, robo)).json).toEqual({ gravadas: 2, recusadas: [] });
    const { json, texto } = await m.admin("/api/admin/empresas/20000036000182");
    expect(json).toMatchObject({
      site: "https://bella.com.br/", cardapio: { url: "https://bella.com.br/cardapio", itens: 3, faixa: 2 }, nota: 4.4, sancao: "nao", divida: "nao_verificado",
      subtipo: { nome: "Pizzaria", origem: "razao" },
    }); // prettier-ignore
    expect(json.frentes.map((f: { estado: string }) => f.estado)).toEqual(["nao_achou", "achou", "achou", "achou"]);
    expect(json.frentes[2].dados).toMatchObject({ cozinha: "italiana", cardapio: { itens: [{ n: "Pizza margherita", p: 49.9 }, {}, { n: "Suco" }] }, preco: { mediana: 47.45 } });
    expect(texto).not.toContain("98765");
    const outra = (await m.admin("/api/admin/empresas/12ABC34501DE35")).json;
    expect(outra).toMatchObject({ sancao: "nao_verificado", frentes: [{ estado: "erro" }, { estado: "nao_achou", motivo: "domínio não existe" }, { estado: "nao_verificada" }, { estado: "nao_verificada" }] });
  });

  it("limpa CPF, contato e endereço que não seja http", async () => {
    const m = await comAdmin([1], {
      nome: "ANA SOUZA 12345678909 PADARIA", site: "javascript:alert(1)", cardapio_url: "http://u:s@x.com/", cardapio_itens: 5,
      frentes: [frente("C", { url: "ftp://x.com", dados: { resumo: "ligue 11 98765-4321", outro: "x", cardapio: { itens: Array.from({ length: 60 }, (_, i) => ({ n: `Item ${i} ${"x".repeat(300)}` })) } } })],
    }); // prettier-ignore
    expect(m.r.json).toEqual({ gravadas: 1, recusadas: [] });
    const e = m.banco.sql.prepare("SELECT nome, nome_busca, site, cardapio_url FROM enriquecimento").get();
    expect(e).toEqual({ nome: "ANA SOUZA PADARIA", nome_busca: "ANA SOUZA PADARIA", site: null, cardapio_url: null });
    const f = m.banco.sql.prepare("SELECT fonte_url, dados_json FROM enriquecimento_frente").get() as { fonte_url: null; dados_json: string };
    expect(f.fonte_url).toBeNull();
    expect(f.dados_json.length).toBeLessThanOrEqual(6000);
    expect(f.dados_json).not.toMatch(/98765|outro/);
    expect(limpo("Fone +55 (11) 98765-4321 <b>", 99)).toBe("Fone b");
  });

  it("dado antigo não substitui o novo, e frente não verificada não apaga a verificada", async () => {
    const m = await comAdmin([1], { site: "https://nova.com/", sancao: true, frentes: [frente("A"), frente("B", { url: "https://nova.com/" })] });
    await m.cliente("/api/robos/enriquecimento", await lote(m, [1], { site: "https://velha.com/", frentes: [frente("B", { em: EM - 5, url: "https://velha.com/" })] }), robo);
    const ler = () => m.banco.sql.prepare("SELECT site, sancao, frentes_ok, atualizado_em FROM enriquecimento").get();
    expect(ler()).toEqual({ site: "https://nova.com/", sancao: 1, frentes_ok: 3, atualizado_em: EM });
    expect(m.banco.sql.prepare("SELECT fonte_url FROM enriquecimento_frente WHERE frente = 'B'").get()).toEqual({ fonte_url: "https://nova.com/" });
    await m.cliente("/api/robos/enriquecimento", await lote(m, [1], { site: "https://nova.com/", frentes: [frente("A", { estado: "erro", em: EM + 5 })] }), robo);
    expect(ler()).toEqual({ site: "https://nova.com/", sancao: 1, frentes_ok: 3, atualizado_em: EM + 5 });
  });

  it("recusa lote grande, vazio ou sem mês, e para no corte da conta", async () => {
    const m = montar({ ROBO_TOKEN });
    const { empresas } = await lote(m, [1]);
    const enviar = (corpo: unknown) => m.cliente("/api/robos/enriquecimento", corpo, robo);
    expect((await enviar({ versao: VERSAO, empresas: Array(51).fill(empresas[0]) })).status).toBe(400);
    expect((await enviar({ versao: VERSAO, empresas: [] })).status).toBe(400);
    expect((await enviar({ versao: "hoje", empresas })).status).toBe(400);
    expect((await enviar({ versao: VERSAO, empresas, x: "x".repeat(200_000) })).status).toBe(413);
  });

  it("um lote de 50 usa poucas gravações", async () => {
    const m = montar({ ROBO_TOKEN });
    const linhas = Array.from({ length: 80 }, (_, i) => i);
    const registros = (await lerRegistros(m.env, VERSAO, "SP", linhas)).filter((r) => !r.pn).slice(0, 50);
    const corpo = await lote(m, registros.map((r) => r.linha), { frentes: ["A", "B", "C", "D"].map((f) => frente(f)) });
    expect((await m.cliente("/api/robos/enriquecimento", corpo, robo)).json.gravadas).toBe(50);
    const { d1_gravadas } = m.banco.sql.prepare("SELECT d1_gravadas FROM uso_dia").get() as { d1_gravadas: number };
    expect(d1_gravadas).toBeLessThanOrEqual(50 * 5 + 2);
  });

  it("guarda o histórico das execuções, sem texto pessoal, e tira as mais antigas acima do teto", async () => {
    const m = await comAdmin([1, 3, 6]);
    const enviar = (corpo: unknown) => m.cliente("/api/robos/execucao", corpo, robo);
    expect((await enviar({ id: "9.1", uf: "SP", estado: "rodando", inicio: EM })).status).toBe(200);
    await enviar({ id: "9.1", uf: "SP", estado: "parcial", inicio: EM + 99, resumo: { C: { chamadas: 3, erro: "a@b.com" } } });
    expect((await enviar({ id: "9.1", uf: "SP", estado: "x" })).status).toBe(400);
    const { execucoes } = (await m.admin("/api/admin/execucoes")).json;
    expect(execucoes).toMatchObject([{ id: "9.1", uf: "SP", inicio: EM, estado: "parcial", resumo: { C: { chamadas: 3 } } }]);
    expect(execucoes[0].fim).toBeGreaterThan(EM);
    const contar = async () => (await m.admin("/api/admin/execucoes")).json.pendencias;
    expect(await contar()).toEqual({ reprocessar: 0, correcoes: 0 });
    await m.admin(`/api/admin/empresas/${CNPJ}/reprocessar`, {});
    await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: 0 });
    expect(await contar()).toEqual({ reprocessar: 1, correcoes: 1 });
    expect(JSON.stringify(execucoes)).not.toContain("a@b");
    await limparExcesso(new BancoMedido(m.banco), 1);
    expect(m.banco.sql.prepare("SELECT (SELECT COUNT(*) FROM enriquecimento) AS e, (SELECT COUNT(*) FROM enriquecimento_frente) AS f").get()).toEqual({ e: 1, f: 1 });
  });

  it("quem pede para sair some das quatro tabelas na hora", async () => {
    const m = await comAdmin([1, 3]);
    await m.admin(`/api/admin/empresas/${CNPJ}/subtipo`, { subtipo: 0 });
    await m.admin(`/api/admin/empresas/${CNPJ}/reprocessar`, {});
    await m.cliente("/v1/optout", { cnpj: CNPJ });
    for (const t of ["enriquecimento", "enriquecimento_frente", "subtipo_correcao", "enriquecimento_pedido"]) {
      expect(m.banco.sql.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE cnpj = ?`).get(CNPJ)).toEqual({ n: 0 });
    }
    expect((await m.admin(`/api/admin/empresas/${CNPJ}`)).status).toBe(404);
    expect((await m.admin("/api/admin/empresas")).json.empresas).toHaveLength(1);
  });
});

describe("comprador", () => {
  it("a prévia mostra o tipo de negócio só quando há confiança", async () => {
    const { cliente } = montar();
    const { empresas } = (await cliente(`/api/previa?uf=SP&l=${encodeURIComponent(compactar([1, 4, 14]))}`)).json;
    const publicos = (await lerRegistros(montar().env, VERSAO, "SP", [1, 4, 14])).map((r) => (r.extra ? JSON.parse(r.extra).subtipo : undefined));
    expect(empresas.map((e: { tipo: string | null }) => e.tipo !== null)).toEqual(publicos.map((s) => Boolean(s && s.c >= 60)));
    expect(empresas[2].tipo).toBe("Padaria e confeitaria");
  });

  it("reconhece o tipo de cliente na frase, mesmo sem IA", async () => {
    const r = await montar().cliente("/v1/ia/categoria", { texto: "vendo queijo para pizzarias" });
    expect(r.json).toMatchObject({ categoria: null, modo: "dados" });
    expect(r.json.subtipos.map((s: { chave: string }) => s.chave)).toContain("pizzaria");
  });

  it("acompanha só empresa comprada, e só na própria conta", async () => {
    const m = montar();
    const outro = m.navegador();
    expect((await m.cliente("/v1/acompanhamento")).json).toEqual({ itens: [] });
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: [1], estado: "cliente" })).status).toBe(401);
    await m.cliente("/v1/compras", pedido([item([1, 3])]));
    await outro("/v1/compras", pedido([item([6])]));
    const { etiquetas } = (await m.cliente("/v1/dedupe", { cnpjs: [CNPJ] })).json;
    const minha = new DataView(Uint8Array.from(atob(etiquetas), (x) => x.charCodeAt(0)).buffer).getUint32(0, true);
    expect((await outro("/v1/acompanhamento", { etiquetas: [minha], estado: "cliente" })).status).toBe(404);
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: [minha], estado: "amigo" })).status).toBe(400);
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: [minha, 7], estado: "cliente" })).status).toBe(404);
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: [minha], estado: "em_contato" })).status).toBe(200);
    await m.cliente("/v1/acompanhamento", { etiquetas: [minha], estado: "cliente" });
    expect((await m.cliente("/v1/acompanhamento")).json.itens).toMatchObject([{ etiqueta: minha, estado: "cliente" }]);
    expect((await outro("/v1/acompanhamento")).json).toEqual({ itens: [] });
    await m.cliente("/v1/acompanhamento", { etiquetas: [minha], estado: "novo" });
    expect((await m.cliente("/v1/acompanhamento")).json).toEqual({ itens: [] });
  });
});

describe("condições de segurança e cota (revisão)", () => {
  it("exportar empresas respeita limite diário de 20.000 linhas e exige admin", async () => {
    const m = await comAdmin([1, 3]);
    expect((await m.cliente("/api/admin/empresas/exportar")).status).toBe(401);

    const ok = await m.admin("/api/admin/empresas/exportar");
    expect(ok.status).toBe(200);
    expect(ok.resposta.headers.get("x-exportacao-limite-dia")).toBe("20000");
    expect(Number(ok.resposta.headers.get("x-exportacao-restante-dia"))).toBe(19998);

    const hoje = Math.floor(Date.now() / 1000);
    m.banco.sql
      .prepare("INSERT INTO admin_auditoria (em, por, acao, para) VALUES (?, ?, 'empresas.exportar', ?)")
      .run(hoje, EMAIL_ADMIN, JSON.stringify({ quantidade: 19_997 }));
    const parcial = await m.admin("/api/admin/empresas/exportar");
    expect(parcial.status).toBe(200);
    const linhasParcial = parcial.texto.trim().split("\n");
    expect(linhasParcial).toHaveLength(2);
    expect(parcial.resposta.headers.get("x-exportacao-restante-dia")).toBe("0");

    const bloqueado = await m.admin("/api/admin/empresas/exportar");
    expect(bloqueado.status).toBe(429);
  });

  it("rotas /api/robos/* têm rate limit próprio, comparação constante e recusam natureza 2135/MEI", async () => {
    const m = montar({ ROBO_TOKEN });
    expect((await m.cliente("/api/robos/pendencias")).status).toBe(401);
    expect((await m.cliente("/api/robos/pendencias", undefined, { authorization: "Bearer errado-mas-longo-o-bastante-12345" })).status).toBe(401);

    const corpo2135 = await lote(m, [1], { pn: false, natureza: "2135" });
    const corpoMei = await lote(m, [3], { pn: false, mei: true });
    const r2135 = await m.cliente(
      "/api/robos/enriquecimento",
      { versao: VERSAO, empresas: [...corpo2135.empresas, ...corpoMei.empresas] },
      robo,
    );
    expect(r2135.status).toBe(200);
    expect(r2135.json.gravadas).toBe(0);
    expect(r2135.json.recusadas).toHaveLength(2);

    let ultimo = 200;
    for (let i = 0; i < 16; i++) {
      ultimo = (await m.cliente("/api/robos/pendencias", undefined, robo)).status;
    }
    expect(ultimo).toBe(429);
  });
});
