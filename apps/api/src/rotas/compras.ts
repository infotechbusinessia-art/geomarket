import { compactar, paraBase64 } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Contexto, type Ctx } from "../ambiente.js";
import { cotar, type Cotacao } from "../compra/cotacao.js";
import { entregarParte, type ItemGuardado } from "../compra/entrega.js";
import { retirados } from "../compra/optout.js";
import { atual } from "../dados/pacote.js";
import { agora, contaExistente, garantirConta, sha256Hex } from "../visitante.js";
import { debito, saldoDaConta } from "../wallet.js";
import { exigirVersao } from "./previa.js";

type Pedido = {
  id: string;
  versao: string;
  descricao: string;
  itens_json: string;
  niveis: string;
  qtd: number;
  creditos: number;
  criada_em: number;
};

const resumo = ({ id, versao, descricao, qtd, creditos, criada_em }: Pedido) => ({
  id,
  versao,
  descricao,
  qtd,
  creditos,
  criada_em,
});

async function pedidoDoVisitante(c: Contexto): Promise<Pedido> {
  const db = c.get("db");
  const conta = await contaExistente(c, db);
  const pedido = conta
    ? await db
        .prepare("SELECT * FROM pedido WHERE id = ? AND conta_id = ?")
        .bind(c.req.param("id"), conta)
        .first<Pedido>()
    : null;
  if (!pedido) throw new ErroDeUso(404, "Compra não encontrada nesta conta.");
  return pedido;
}

/** O preço e a seleção são da versão que o navegador leu: depois de uma carga nova, a busca precisa ser refeita. */
async function conferirVersao(c: Contexto, versao: unknown): Promise<string> {
  const noAr = (await atual(c.env)).versao;
  exigirVersao(versao, noAr);
  return noAr;
}

function guardar({ novas }: Cotacao) {
  const itens: ItemGuardado[] = [];
  const etiquetas = new DataView(new ArrayBuffer(novas.length * 4));
  const niveis = new Uint8Array(novas.length);
  let i = 0;
  for (const uf of new Set(novas.map((n) => n.uf))) {
    const linhas = novas.filter((n) => n.uf === uf);
    itens.push({ uf, linhas: compactar(linhas.map((l) => l.linha)) });
    for (const l of linhas) {
      etiquetas.setUint32(i * 4, l.etiqueta, true);
      niveis[i++] = l.nivel;
    }
  }
  return {
    itens: JSON.stringify(itens),
    etiquetas: paraBase64(new Uint8Array(etiquetas.buffer)),
    niveis: paraBase64(niveis),
  };
}

export const compras = new Hono<Ctx>()
  /** Quanto custa o carrinho agora, sem o que já foi comprado. Não grava nada. */
  .post("/v1/compras/orcamento", async (c) => {
    const db = c.get("db");
    const { versao, itens } = await c.req.json<{ versao?: unknown; itens?: unknown }>();
    await conferirVersao(c, versao);
    const conta = await contaExistente(c, db);
    const q = await cotar(c.env, db, conta, itens);
    const porNivel = [0, 0, 0];
    q.novas.forEach((n) => porNivel[n.nivel]!++);
    return c.json({
      empresas: q.novas.length,
      creditos: q.creditos,
      por_nivel: porNivel,
      ja_compradas: q.jaCompradas,
      retiradas: q.retiradas,
    });
  })

  .post("/v1/compras", async (c) => {
    const db = c.get("db");
    const corpo = await c.req.json<{ versao?: unknown; itens?: unknown; descricao?: unknown; idem?: string }>();
    if (!/^[\w-]{8,64}$/.test(corpo.idem ?? "")) throw new ErroDeUso(400, "Identificador da compra inválido.");
    const conta = await garantirConta(c, db);
    const id = (await sha256Hex(`${conta}:${corpo.idem}`)).slice(0, 32);
    const jaFeita = async () => {
      const p = await db.prepare("SELECT * FROM pedido WHERE id = ?").bind(id).first<Pedido>();
      return p && { compra: resumo(p), repetida: true, saldo: await saldoDaConta(db, conta) };
    };
    const repetida = await jaFeita();
    if (repetida) return c.json(repetida);

    const versao = await conferirVersao(c, corpo.versao);
    const ultima = await db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM pedido WHERE conta_id = ?")
      .bind(conta)
      .first<{ seq: number }>();
    const cotacao = await cotar(c.env, db, conta, corpo.itens);
    if (!cotacao.novas.length) {
      throw new ErroDeUso(409, "Você já comprou estas empresas. O arquivo está em Compras.");
    }
    const { creditos } = cotacao;
    const instrucoes = await debito(db, { contaId: conta, creditos, produto: "lead", referencia: id, idem: id });
    if (!instrucoes) {
      throw new ErroDeUso(402, "Créditos insuficientes.", { saldo: await saldoDaConta(db, conta), necessario: creditos });
    }

    const guardado = guardar(cotacao);
    const pedido: Pedido = {
      id,
      versao,
      descricao: String(corpo.descricao ?? "").replace(/\s+/g, " ").trim().slice(0, 140) || "Empresas",
      itens_json: guardado.itens,
      niveis: guardado.niveis,
      qtd: cotacao.novas.length,
      creditos,
      criada_em: agora(),
    };
    try {
      await db.batch([
        ...instrucoes,
        db
          .prepare(
            `INSERT INTO pedido (id, conta_id, seq, versao, descricao, itens_json, etiquetas, niveis, qtd, creditos, criada_em)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            conta,
            (ultima?.seq ?? 0) + 1,
            versao,
            pedido.descricao,
            pedido.itens_json,
            guardado.etiquetas,
            pedido.niveis,
            pedido.qtd,
            creditos,
            pedido.criada_em,
          ),
      ]);
    } catch (erro) {
      // Dois cliques ao mesmo tempo: a transação que perdeu não debita nada.
      const vencedora = await jaFeita();
      if (vencedora) return c.json(vencedora);
      console.error("compra não concluída", erro);
      throw new ErroDeUso(409, "Sua conta mudou durante a compra. Nada foi debitado; tente de novo.");
    }
    return c.json({
      compra: resumo(pedido),
      ja_compradas: cotacao.jaCompradas,
      retiradas: cotacao.retiradas,
      saldo: await saldoDaConta(db, conta),
    });
  })

  .get("/v1/compras", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    if (!conta) return c.json({ compras: [] });
    const { results } = await db
      .prepare(
        "SELECT id, versao, descricao, qtd, creditos, criada_em FROM pedido WHERE conta_id = ? ORDER BY seq DESC LIMIT 100",
      )
      .bind(conta)
      .all<Pedido>();
    return c.json({ compras: results.map(resumo) });
  })

  /** Linhas da versão no ar que a conta já tem. As de meses anteriores são reconhecidas no orçamento, pela etiqueta. */
  .get("/v1/compras/linhas", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    const { versao } = await atual(c.env);
    if (!conta) return c.json({ versao, itens: [] });
    const { results } = await db
      .prepare("SELECT itens_json FROM pedido WHERE conta_id = ? AND versao = ?")
      .bind(conta, versao)
      .all<{ itens_json: string }>();
    return c.json({ versao, itens: results.flatMap((r) => JSON.parse(r.itens_json) as ItemGuardado[]) });
  })

  /** Uma parte do arquivo. O navegador pede de 0 até `partes` - 1 e monta o Excel ou o CSV. */
  .get("/v1/compras/:id/parte", async (c) => {
    const numero = Number(c.req.query("n") ?? 0);
    if (!Number.isSafeInteger(numero) || numero < 0) throw new ErroDeUso(400, "Parte inválida.");
    const pedido = await pedidoDoVisitante(c);
    const parte = await entregarParte(c.env, pedido, numero, await retirados(c.env, c.get("db")));
    if (!parte) throw new ErroDeUso(404, "Esta parte do arquivo não existe.");
    return c.json({ compra: resumo(pedido), ...parte });
  });
