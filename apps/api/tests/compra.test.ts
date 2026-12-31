import { describe, expect, it } from "vitest";
import { itens, montar } from "./apoio.js";

const IDEM = "compra-0001";

describe("busca", () => {
  it("esconde EI por padrão, mostra só dados mascarados e registra a busca", async () => {
    const { cliente, banco } = montar();
    const r = await cliente("/api/busca?cidade=6291&setor=56");
    expect(r.json.total).toBe(1);
    expect(r.texto).not.toMatch(/19131243000197|EMPRESA 3|a@a\.com/);
    expect((await cliente("/api/busca?cidade=6291&setor=56&ei=1")).json.total).toBe(2);
    expect(banco.sql.prepare("SELECT query_norm, resultados FROM busca_evento").all()[0]).toEqual({
      query_norm: "Alimentação · Campinas",
      resultados: 1,
    });
  });

  it("filtra por atividade, bairro e contato, e exige cidade ou setor", async () => {
    const { cliente } = montar();
    expect((await cliente("/api/busca?setor=5611203")).json.total).toBe(1);
    expect((await cliente("/api/busca?setor=56&contato=telefone")).json.total).toBe(1);
    expect((await cliente("/api/busca?setor=56&bairro=CENTRO")).json.total).toBe(3);
    expect((await cliente("/api/busca")).status).toBe(400);
    expect((await cliente("/api/busca?setor=99")).status).toBe(400);
  });
});

describe("compra", () => {
  it("debita o preço do servidor, entrega CSV e XLSX e marca como comprada", async () => {
    const { cliente } = montar();
    expect((await cliente("/v1/carteira")).json.saldo).toBe(25);
    const r = await cliente("/v1/compras", { itens: itens(1, 2), idem: IDEM });
    expect(r.json).toMatchObject({ saldo: 23, compra: { qtd: 2, creditos: 2 } });

    const { id } = r.json.compra;
    const csv = await cliente(`/v1/compras/${id}/arquivo?formato=csv`);
    expect(csv.resposta.headers.get("content-disposition")).toMatch(/attachment; .*2-empresas\.csv/);
    expect(csv.texto).toContain("11.222.333/0001-81;EMPRESA 1 LTDA;;(11) 3333-4444;a@a.com");
    expect(csv.texto.trim().split("\r\n")).toHaveLength(3);
    const xlsx = await cliente(`/v1/compras/${id}/arquivo?formato=xlsx`);
    expect(xlsx.texto.startsWith("PK")).toBe(true);

    const busca = await cliente("/api/busca?setor=56");
    expect(busca.json.empresas.map((e: { comprada: boolean }) => e.comprada)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("repetir o mesmo pedido, mesmo em paralelo, cobra uma vez", async () => {
    const { cliente } = montar();
    await cliente("/v1/compras", { itens: itens(3), idem: "primeira-1" });
    const pedidos = await Promise.all(
      [1, 2, 3].map(() => cliente("/v1/compras", { itens: itens(1), idem: IDEM })),
    );
    expect(pedidos.map((p) => p.status)).toEqual([200, 200, 200]);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(23);
  });

  it("não cobra de novo por empresa já comprada", async () => {
    const { cliente } = montar();
    await cliente("/v1/compras", { itens: itens(1), idem: "compra-aaaa" });
    const r = await cliente("/v1/compras", { itens: itens(1, 2), idem: "compra-bbbb" });
    expect(r.json).toMatchObject({ saldo: 23, ja_compradas: 1, compra: { qtd: 1 } });
    const s = await cliente("/v1/compras", { itens: itens(1), idem: "compra-cccc" });
    expect(s.status).toBe(409);
  });

  it("sem saldo não debita nada e informa quanto falta", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", { itens: itens(1), idem: IDEM });
    banco.sql.exec("UPDATE credito_lote SET restante = 1");
    const r = await cliente("/v1/compras", { itens: itens(2, 3), idem: "compra-dddd" });
    expect(r.status).toBe(402);
    expect(r.json).toMatchObject({ saldo: 1, necessario: 2 });
    expect((await cliente("/v1/carteira")).json.saldo).toBe(1);
  });

  it("ignora créditos vencidos", async () => {
    const { cliente, banco } = montar();
    await cliente("/v1/compras", { itens: itens(1), idem: IDEM });
    banco.sql.exec("UPDATE credito_lote SET expira_em = 1");
    expect((await cliente("/v1/carteira")).json.saldo).toBe(0);
  });

  it("empresário individual sai sem contato, sem número e com CNPJ mascarado", async () => {
    const { cliente, banco } = montar();
    // Mesmo que a carga falhasse e trouxesse contato, a entrega não o repassa.
    banco.sql.exec("UPDATE entrega_lead SET telefone='1199998888', email='x@x.com' WHERE lead_id=4");
    const r = await cliente("/v1/compras", { itens: itens(4), idem: IDEM });
    const csv = await cliente(`/v1/compras/${r.json.compra.id}/arquivo`);
    expect(csv.texto).toContain("Empresário individual (sem contato)");
    expect(csv.texto).not.toMatch(/00000000000191|9999|x@x\.com/);
  });

  it("um visitante não vê a compra nem o Pix do outro", async () => {
    const { cliente, navegador } = montar();
    const outro = navegador();
    const compra = await cliente("/v1/compras", { itens: itens(1), idem: IDEM });
    const pix = await cliente("/v1/pagamentos/pix", { pacoteId: "inicial" });
    await outro("/v1/compras", { itens: itens(2), idem: IDEM });
    expect((await outro(`/v1/compras/${compra.json.compra.id}/arquivo`)).status).toBe(404);
    expect(
      (await outro(`/v1/pagamentos/${pix.json.pagamentoId}/simular-aprovacao`, {})).status,
    ).toBe(404);
  });

  it("recusa nível indisponível, lote grande e pedido de outro site", async () => {
    const { cliente } = montar();
    const nivel = { itens: [{ lead_id: 1, nivel: "vertical" }], idem: IDEM };
    expect((await cliente("/v1/compras", nivel)).status).toBe(400);
    const muitos = itens(...Array.from({ length: 201 }, (_, i) => i + 1));
    expect((await cliente("/v1/compras", { itens: muitos, idem: IDEM })).status).toBe(400);
    const fora = { "sec-fetch-site": "cross-site" };
    expect((await cliente("/v1/compras", { itens: itens(1), idem: IDEM }, fora)).status).toBe(403);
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
    const { externo_id } = banco.sql.prepare("SELECT externo_id FROM pagamento").get() as {
      externo_id: string;
    };
    const corpo = { externo_id, status: "approved" };
    const falso = await cliente("/v1/webhooks/mock", corpo, { "x-mock-signature": "0".repeat(64) });
    expect(falso.status).toBe(401);
    expect((await cliente("/v1/carteira")).json.saldo).toBe(25);
  });

  it("assinatura, que daria crédito sem cobrança, não existe em produção", async () => {
    const { cliente } = montar();
    expect((await cliente("/v1/assinaturas", { plano: "equipe" })).status).toBe(404);
  });
});

describe("minha base e privacidade", () => {
  it("encontra as empresas já conhecidas e não grava o que recebeu", async () => {
    const { cliente, banco } = montar();
    const r = await cliente("/v1/dedupe", {
      cnpjs: ["11.222.333/0001-81", "11222333000181", "33.000.167/0001-01", "123"],
    });
    expect(r.json.validos).toBe(2);
    expect(r.json.encontradas.map((e: { id: number }) => e.id)).toEqual([1, 5]);
    expect(banco.sql.prepare("SELECT COUNT(*) AS n FROM conta").get()).toEqual({ n: 0 });
  });

  it("quem pede para sair some da busca e dos arquivos já comprados", async () => {
    const { cliente } = montar();
    const r = await cliente("/v1/compras", { itens: itens(1, 2), idem: IDEM });
    expect((await cliente("/v1/optout", { cnpj: "11.222.333/0001-81" })).status).toBe(200);
    expect((await cliente("/v1/optout", { cnpj: "11.222.333/0001-81" })).status).toBe(200);
    expect((await cliente("/api/busca?setor=56")).json.total).toBe(2);
    const compra = await cliente(`/v1/compras/${r.json.compra.id}`);
    expect(compra.json).toMatchObject({ indisponiveis: 1 });
    expect(compra.texto).not.toContain("EMPRESA 1");
    const nova = await cliente("/v1/compras", { itens: itens(1, 3), idem: "compra-eeee" });
    expect(nova.json.indisponiveis).toEqual([1]);
  });
});
