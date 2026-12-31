import { compactar, deBase64, descompactar } from "@infotech/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fatiar } from "../src/compra/entrega.js";
import { criarEtiquetador } from "../src/dados/etiqueta.js";
import { mascarar } from "../src/rotas/previa.js";
import { baixar, CHAVE, item, montar, pedido, VERSAO } from "./apoio.js";

/* Linhas de SP em fixtures/pacote: 1, 3 e 6 são empresas comuns; 4 é pessoa natural;
   11 tem site; 14 tem site, cardápio e nota. */

describe("prévia", () => {
  it("mostra até cinco nomes escondidos, sem contato, e registra a busca", async () => {
    const { cliente, banco } = montar();
    const l = encodeURIComponent(compactar([1, 3, 4, 6, 7, 8, 9]));
    const r = await cliente(`/api/previa?uf=SP&l=${l}&total=7&dv=47&q=Padarias · São Paulo<b>`);
    expect(r.json.empresas).toHaveLength(5);
    expect(r.json.empresas[0]).toMatchObject({ linha: 1, nome: "CA•• 36", cnpj: "20.•••.•••/0001-••" });
    expect(r.json.empresas[2]).toMatchObject({ nome: "Empresário individual", rua: null });
    expect(r.texto).not.toMatch(/20000036000182|empresa1x36|1125642687|DAS FLORES/);
    expect(banco.sql.prepare("SELECT query_norm, uf, cnae2, resultados FROM busca_evento").all()).toEqual([
      { query_norm: "Padarias · São Paulob", uf: "SP", cnae2: "47", resultados: 7 },
    ]);
  });

  it("recusa estado e linha que não existem", async () => {
    const { cliente } = montar();
    expect((await cliente("/api/previa?uf=XX&l=")).status).toBe(400);
    expect((await cliente(`/api/previa?uf=SP&l=${encodeURIComponent(compactar([999_999]))}`)).status).toBe(400);
    expect((await cliente("/api/previa?uf=SP&l=&total=0&q=Nada aqui")).json.empresas).toEqual([]);
  });

  it("esconde o meio dos nomes", () => {
    expect(mascarar("RESTAURANTE SABOR DA CASA LTDA")).toBe("RE••••• SA••• DA");
  });
});

describe("compra", () => {
  it("debita o preço do servidor e entrega o arquivo decifrado", async () => {
    const { cliente } = montar();
    expect((await cliente("/v1/carteira")).json.saldo).toBe(25);
    const r = await cliente("/v1/compras", pedido([item([1, 3])]));
    expect(r.json).toMatchObject({ saldo: 23, compra: { qtd: 2, creditos: 2, versao: VERSAO } });

    const { colunas, empresas } = await baixar(cliente, r.json.compra.id);
    expect(empresas).toHaveLength(2);
    const primeira = Object.fromEntries(colunas.map((c, i) => [c, empresas[0]![i]]));
    expect(primeira).toMatchObject({
      CNPJ: "20.000.036/0001-82",
      "Razão social": "EMPRESA 10036 LTDA",
      Telefone: "(11) 2564-2687",
      "E-mail": "contato@empresa1x36.com.br",
      Cidade: "Campinas",
      UF: "SP",
    });
    expect(colunas).not.toContain("Site");
    expect((await cliente("/v1/compras/linhas")).json.itens.map((i: { linhas: string }) => descompactar(i.linhas))).toEqual([[1, 3]]);
  });

  it("junta empresas de vários blocos e estados na ordem certa", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", pedido([item([6])], "primeira-1"));
    banco.sql.exec("UPDATE credito_lote SET restante = 900");
    const sp = [0, 255, 256, 257, 470];
    const r = await cliente("/v1/compras", pedido([item([5, 200], "essencial", "RJ"), item(sp)]));
    expect(r.json.compra).toMatchObject({ qtd: 7, creditos: 7 });
    const { colunas, empresas } = await baixar(cliente, r.json.compra.id);
    const uf = empresas.map((e) => e[colunas.indexOf("UF")]);
    expect(uf).toEqual(["RJ", "RJ", "SP", "SP", "SP", "SP", "SP"]);
    expect(new Set(empresas.map((e) => e[0])).size).toBe(7);
  });

  it("cobra o nível maior só quando os dados dele existem, e só a diferença depois", async () => {
    const { cliente } = montar();
    const vertical = [item([1, 11, 14], "vertical")];
    const q = await cliente("/v1/compras/orcamento", { versao: VERSAO, itens: vertical });
    expect(q.json).toMatchObject({ empresas: 3, creditos: 1 + 3 + 8, por_nivel: [1, 1, 1] });

    await cliente("/v1/compras", pedido([item([11, 14])], "primeira-1"));
    const r = await cliente("/v1/compras", pedido(vertical));
    expect(r.json.compra).toMatchObject({ qtd: 3, creditos: 1 + 2 + 7 });
    const { colunas, empresas } = await baixar(cliente, r.json.compra.id);
    const coluna = (nome: string) => empresas.map((e) => e[colunas.indexOf(nome)]);
    expect(coluna("Site")).toEqual([null, "https://empresa.com.br", "https://empresa.com.br"]);
    expect(coluna("Tipo de cozinha")).toEqual([null, null, "Brasileira"]);
  });

  it("entrega o tipo de negócio no Essencial e os itens do cardápio só no Vertical", async () => {
    const { cliente } = montar();
    const ler = async (nivel: string, idem: string) => {
      const r = await cliente("/v1/compras", pedido([item([1, 14], nivel)], idem));
      const { colunas, empresas } = await baixar(cliente, r.json.compra.id);
      return { colunas, linhas: empresas.map((e) => Object.fromEntries(colunas.map((c, i) => [c, e[i]]))) };
    };
    const essencial = await ler("essencial", "compra-aaaa");
    expect(essencial.linhas.map((l) => [l["Tipo de negócio"], l["Confiança do tipo"]])[1]).toEqual([
      "Padaria e confeitaria", // o CNAE exato (90) vence o que o robô leu no site (80)
      "Alta",
    ]);
    expect(essencial.colunas).not.toContain("Itens do cardápio");
    const vertical = await ler("vertical", "compra-bbbb");
    expect(vertical.linhas.at(-1)).toMatchObject({
      "Link do cardápio": "https://empresa.com.br/cardapio",
      "Itens do cardápio": "Pizza margherita (R$ 49,90); Pizza calabresa (R$ 45,00); Suco",
      "Tipo de negócio": "Padaria e confeitaria",
    });
  });

  it("manda a etiqueta de cada empresa na ordem do arquivo, mesmo com parte dela retirada", async () => {
    const m = montar();
    const r = await m.cliente("/v1/compras", pedido([item([5, 200], "essencial", "RJ"), item([1, 3, 6, 300])]));
    const ler = async () => (await m.cliente(`/v1/compras/${r.json.compra.id}/parte?n=0`)).json as { empresas: string[][]; etiquetas: number[] };
    const etiqueta = criarEtiquetador(Uint8Array.from(CHAVE.match(/../g)!, (x) => parseInt(x, 16)));
    // O CNPJ de empresário individual sai parcial; nos outros dá para conferir.
    const conferir = ({ empresas, etiquetas }: Awaited<ReturnType<typeof ler>>) => {
      expect(etiquetas).toHaveLength(empresas.length);
      const completos = empresas.map((e, i) => [e[0]!.replace(/\D/g, ""), etiquetas[i]!] as const).filter(([c]) => c.length === 14);
      expect(completos.length).toBeGreaterThan(2);
      for (const [cnpj, x] of completos) expect(x).toBe(etiqueta(cnpj));
    };
    const antes = await ler();
    conferir(antes);
    await m.cliente("/v1/optout", { cnpj: "20000036000182" });
    const depois = await ler();
    expect(depois.empresas).toHaveLength(antes.empresas.length - 1);
    conferir(depois);
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: depois.etiquetas, estado: "em_contato" })).status).toBe(200);
  });

  it("abre uma empresa comprada no maior nível pago, e só na conta que comprou", async () => {
    const m = montar();
    const ver = (quem: typeof m.cliente, l: number | string, uf = "SP") => quem(`/v1/compras/empresa?uf=${uf}&l=${l}`);
    expect((await ver(m.cliente, 14)).status).toBe(404);
    await m.cliente("/v1/compras", pedido([item([4, 14])], "compra-aaaa"));
    await m.cliente("/v1/compras", pedido([item([14], "vertical")], "compra-bbbb"));
    const { json } = await ver(m.cliente, 14);
    const campo = (nome: string) => json.empresa[json.colunas.indexOf(nome)];
    expect(json).toMatchObject({ nivel: 2 });
    expect(campo("Itens do cardápio")).toContain("Pizza margherita");
    expect(campo("Telefone")).toMatch(/^\(\d\d\)/);
    expect((await m.cliente("/v1/acompanhamento", { etiquetas: [json.etiqueta], estado: "cliente" })).status).toBe(200);

    const outro = m.navegador();
    await outro("/v1/compras", pedido([item([1])]));
    const negado = await ver(outro, 14);
    expect(negado.status).toBe(404);
    expect(negado.texto).not.toContain("colunas");
    for (const l of ["", "x", 999_999, -1, 1.5]) expect((await ver(m.cliente, l)).status).toBe(400);
    expect((await ver(m.cliente, 14, "XX")).status).toBe(400);

    // Empresário individual: comprado ou não, sai sem nome, contato e endereço.
    const ei = (await ver(m.cliente, 4)).json;
    const doEi = (nome: string) => ei.empresa[ei.colunas.indexOf(nome)];
    for (const x of ["Telefone", "Telefone 2", "E-mail", "Nome fantasia", "Endereço", "CEP", "Latitude"]) expect(doEi(x)).toBeNull();
    expect(doEi("CNPJ")).toContain("•");
    expect(doEi("Razão social")).toBe("Empresário individual");
  });

  it("repetir o mesmo pedido, mesmo em paralelo, cobra uma vez", async () => {
    const { cliente } = montar();
    await cliente("/v1/compras", pedido([item([3])], "primeira-1"));
    const respostas = await Promise.all([1, 2, 3].map(() => cliente("/v1/compras", pedido([item([1])]))));
    expect(respostas.map((p) => p.status)).toEqual([200, 200, 200]);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(23);
  });

  it("duas compras diferentes ao mesmo tempo não cobram a mesma empresa duas vezes", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", pedido([item([3])], "primeira-1"));
    await Promise.all(["compra-aaaa", "compra-bbbb"].map((idem) => cliente("/v1/compras", pedido([item([1, 6])], idem))));
    expect(banco.sql.prepare("SELECT COUNT(*) AS n, SUM(qtd) AS q FROM pedido").get()).toEqual({ n: 2, q: 3 });
    expect((await cliente("/v1/carteira")).json.saldo).toBe(22);
  });

  it("não cobra de novo por empresa já comprada, nem depois de uma carga que mudou a ordem", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", pedido([item([1])], "compra-aaaa"));
    banco.sql.exec("UPDATE pedido SET versao = '2026-10'");
    const r = await cliente("/v1/compras", pedido([item([1, 3])], "compra-bbbb"));
    expect(r.json).toMatchObject({ saldo: 23, ja_compradas: 1, compra: { qtd: 1 } });
    expect((await cliente("/v1/compras", pedido([item([1])], "compra-cccc"))).status).toBe(409);
  });

  it("sem saldo não debita nada e informa quanto falta", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", pedido([item([1])], "compra-aaaa"));
    banco.sql.exec("UPDATE credito_lote SET restante = 1");
    const r = await cliente("/v1/compras", pedido([item([3, 6])]));
    expect(r.status).toBe(402);
    expect(r.json).toMatchObject({ saldo: 1, necessario: 2 });
    expect((await cliente("/v1/carteira")).json.saldo).toBe(1);
  });

  it("ignora créditos vencidos", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", pedido([item([1])]));
    banco.sql.exec("UPDATE credito_lote SET expira_em = 1");
    expect((await cliente("/v1/carteira")).json.saldo).toBe(0);
  });

  it("empresário individual sai sem nome, contato, rua e com o CNPJ parcial", async () => {
    const { cliente } = montar();
    const r = await cliente("/v1/compras", pedido([item([4])]));
    const { colunas, empresas } = await baixar(cliente, r.json.compra.id);
    const e = Object.fromEntries(colunas.map((c, i) => [c, empresas[0]![i]]));
    expect(e).toMatchObject({ CNPJ: "20.•••.•••/0001-••", Telefone: null, "E-mail": null, Endereço: null, Latitude: null });
    expect(e.Bairro).toBeTruthy();
    expect(String(e.Abertura)).toMatch(/^\d{4}$/);
  });

  it("um visitante não vê a compra nem o Pix do outro", async () => {
    const { cliente, navegador } = montar();
    const outro = navegador();
    const compra = await cliente("/v1/compras", pedido([item([1])]));
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    await outro("/v1/compras", pedido([item([3])]));
    expect((await outro(`/v1/compras/${compra.json.compra.id}/parte`)).status).toBe(404);
    expect((await outro(`/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`, {})).status).toBe(404);
  });

  it("recusa versão antiga, linha inexistente, nível errado, compra enorme e pedido de outro site", async () => {
    const { cliente } = montar();
    const antiga = await cliente("/v1/compras", { ...pedido([item([1])]), versao: "2026-10" });
    expect(antiga.status).toBe(409);
    expect(antiga.json.versao).toBe(VERSAO);
    for (const itens of [[item([471])], [item([1], "ouro")], [], [{ uf: "SP", nivel: "essencial" }]]) {
      expect((await cliente("/v1/compras", pedido(itens))).status).toBe(400);
    }
    const fora = { "sec-fetch-site": "cross-site" };
    expect((await cliente("/v1/compras", pedido([item([1])]), fora)).status).toBe(403);
    expect((await cliente("/privado/2026-11/SP/0.bin")).status).toBe(404);
  });

  it("sem a chave dos dados não vende nem cobra", async () => {
    const { cliente, env } = montar({ GEOMARKET_DATA_KEY: undefined });
    const r = await cliente("/api/previa?uf=SP&l=AQ==");
    expect(r.status).toBe(503);
    env.GEOMARKET_DATA_KEY = "ff".repeat(32);
    expect((await cliente("/api/previa?uf=SP&l=AQ==")).status).toBe(500);
  });

  it("divide a entrega em partes de poucos blocos sem perder linha", () => {
    const linhas = Array.from({ length: 40 }, (_, i) => i * 256 + (i % 2));
    const itens = [
      { uf: "SP", linhas: compactar(linhas) },
      { uf: "RJ", linhas: compactar([1, 2, 600]) },
    ];
    const niveis = Uint8Array.from({ length: 43 }, (_, i) => i % 3);
    const partes = fatiar(itens, niveis, 256);
    expect(partes).toHaveLength(4);
    expect(partes.flat().filter((f) => f.uf === "SP").flatMap((f) => f.linhas)).toEqual(linhas);
    expect(partes.flat().flatMap((f) => [...f.niveis])).toEqual([...niveis]);
    expect(partes.at(-1)!.at(-1)).toMatchObject({ uf: "RJ", linhas: [1, 2, 600] });
  });
});

describe("Pix simulado", () => {
  it("credita uma única vez, mesmo com aprovação repetida em paralelo", async () => {
    const { cliente } = montar();
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial", idem: "pix-00001" });
    expect(pix.json).toMatchObject({ creditos: 500, valorCentavos: 4900, simulado: true });
    expect(pix.json.codigo).toContain("PIX SIMULADO");
    const url = `/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`;
    const respostas = await Promise.all([1, 2, 3].map(() => cliente(url, {})));
    expect(respostas.filter((r) => r.json.credited)).toHaveLength(1);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(525);
  });

  it("webhook só credita com assinatura válida", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    const { externo_id } = banco.sql.prepare("SELECT externo_id FROM pagamento").get() as { externo_id: string };
    const falso = await cliente("/v1/webhooks/mock", { externo_id, status: "approved" }, { "x-mock-signature": "0".repeat(64) });
    expect(falso.status).toBe(401);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(25);
  });

  it("assinatura, que daria crédito sem cobrança, não existe em produção", async () => {
    const { cliente } = montar();
    expect((await cliente("/v1/assinaturas", { plano: "equipe" })).status).toBe(404);
  });
});

describe("minha base, listas e privacidade", () => {
  it("a etiqueta calculada aqui é a mesma que o pipeline grava", async () => {
    const vetores = JSON.parse(readFileSync(new URL("../../../tests/geomarket/etiquetas.json", import.meta.url), "utf8"));
    const etiqueta = criarEtiquetador(Uint8Array.from({ length: 16 }, (_, i) => i));
    expect(["00000000000191", "12ABC34501DE35"].map(etiqueta)).toEqual(vetores.etiquetas ?? vetores);

    const { cliente } = montar();
    const r = await cliente("/v1/dedupe", { cnpjs: ["20.000.036/0001-82", "20000036000182", "20000120000104", "123"] });
    expect(r.json.validos).toBe(2);
    const e = deBase64(r.json.etiquetas);
    const t = new Uint8Array(readFileSync(new URL("../../../fixtures/pacote/dados/2026-11/t/SP/0.bin", import.meta.url)));
    expect([...e]).toEqual([...t.subarray(4, 8), ...t.subarray(12, 16)]);
  });

  it("não grava o que recebeu na comparação", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/dedupe", { cnpjs: ["20000036000182"] });
    expect(banco.sql.prepare("SELECT COUNT(*) AS n FROM conta").get()).toEqual({ n: 0 });
  });

  it("quem pede para sair some da prévia, da venda e dos arquivos já comprados", async () => {
    const { cliente } = montar();
    const r = await cliente("/v1/compras", pedido([item([1, 3])]));
    for (let i = 0; i < 2; i++) expect((await cliente("/v1/optout", { cnpj: "20.000.036/0001-82" })).status).toBe(200);
    expect((await cliente("/v1/optout", { cnpj: "20.000.036/0001-00" })).status).toBe(400);
    const l = encodeURIComponent(compactar([1, 6]));
    expect((await cliente(`/api/previa?uf=SP&l=${l}`)).json.empresas.map((e: { linha: number }) => e.linha)).toEqual([6]);
    expect((await baixar(cliente, r.json.compra.id)).empresas.map((e) => e[1])).toEqual(["EMPRESA 10120 LTDA"]);
    const nova = await cliente("/v1/compras", pedido([item([1, 6])], "compra-eeee"));
    expect(nova.json).toMatchObject({ retiradas: 1, compra: { qtd: 1 } });
  });

  it("guarda, lista e apaga buscas salvas só do dono", async () => {
    const { cliente, navegador } = montar();
    const consulta = "uf=SP&mun=3509502&cat=carne-bovina&tel=1";
    const { json } = await cliente("/v1/listas", { nome: "  Padarias  ", consulta, total: 12 });
    expect((await cliente("/v1/listas")).json.listas).toMatchObject([{ nome: "Padarias", consulta, total: 12, versao: VERSAO }]);
    await navegador()(`/v1/listas/${json.id}/apagar`, {});
    expect((await cliente("/v1/listas")).json.listas).toHaveLength(1);
    await cliente(`/v1/listas/${json.id}/apagar`, {});
    expect((await cliente("/v1/listas")).json.listas).toEqual([]);
    expect((await cliente("/v1/listas", { nome: "x", consulta: "<script>", total: 1 })).status).toBe(400);
  });
});
