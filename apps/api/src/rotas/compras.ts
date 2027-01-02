import { lerRegistros } from "../dados/registros.js";
import { compactar, deBase64, descompactar, paraBase64 } from "@infotech/core";
import { Hono } from "hono";
import { adminDaSessao } from "../admin/auth.js";
import { linhaDeAuditoria } from "../admin/auditoria.js";
import { ErroDeUso, type Contexto, type Ctx } from "../ambiente.js";
import type { BancoMedido } from "../db/medido.js";
import { cotar, type Cotacao } from "../compra/cotacao.js";
import { entregarParte, type ItemGuardado } from "../compra/entrega.js";
import { retirados } from "../compra/optout.js";
import { atual, conferirLinhas } from "../dados/pacote.js";
import { agora, contaExistente, garantirConta, garantirContaDoAdmin, sha256Hex } from "../visitante.js";
import { debito, saldoDaConta } from "../wallet.js";
import { exigirVersao } from "./previa.js";

type Pedido = {
  id: string;
  versao: string;
  descricao: string;
  itens_json: string;
  niveis: string;
  etiquetas: string;
  qtd: number;
  creditos: number;
  criada_em: number;
  admin?: number;
};

/**
 * Compra do admin (sem débito de crédito): marcada na auditoria, gravada na mesma transação do pedido.
 * Assim o histórico mostra tipo "admin" sem coluna nova em pedido.
 */
const COMPRA_DO_ADMIN = `EXISTS (
  SELECT 1 FROM admin_auditoria a
   WHERE a.acao = 'compra.admin' AND json_extract(a.para, '$.compra') = pedido.id)`;

const resumo = ({ id, versao, descricao, qtd, creditos, criada_em, admin }: Pedido) => ({
  id,
  versao,
  descricao,
  qtd,
  creditos,
  criada_em,
  tipo: admin ? ("admin" as const) : ("cliente" as const),
});

async function ehCompraDoAdmin(db: BancoMedido, id: string): Promise<boolean> {
  const r = await db
    .prepare(`SELECT ${COMPRA_DO_ADMIN} AS admin FROM pedido WHERE id = ?`)
    .bind(id)
    .first<{ admin: number }>();
  return Boolean(r?.admin);
}

async function pedidoDoVisitante(c: Contexto): Promise<Pedido> {
  const db = c.get("db");
  const conta = await contaExistente(c, db);
  const pedido = conta
    ? await db
        .prepare(`SELECT *, ${COMPRA_DO_ADMIN} AS admin FROM pedido WHERE id = ? AND conta_id = ?`)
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
    const admin = Boolean(await adminDaSessao(c));
    const q = await cotar(c.env, db, conta, itens);
    const porNivel = [0, 0, 0];
    q.novas.forEach((n) => porNivel[n.nivel]!++);
    return c.json({
      empresas: q.novas.length,
      // Admin não gasta crédito: o carrinho mostra 0 e nunca pede para comprar créditos.
      creditos: admin ? 0 : q.creditos,
      admin,
      por_nivel: porNivel,
      ja_compradas: q.jaCompradas,
      retiradas: q.retiradas,
    });
  })

  .post("/v1/compras", async (c) => {
    const db = c.get("db");
    const corpo = await c.req.json<{ versao?: unknown; itens?: unknown; descricao?: unknown; idem?: string }>();
    if (!/^[\w-]{8,64}$/.test(corpo.idem ?? "")) throw new ErroDeUso(400, "Identificador da compra inválido.");
    const admin = await adminDaSessao(c);
    const conta = admin ? await garantirContaDoAdmin(c, db) : await garantirConta(c, db);
    const id = (await sha256Hex(`${conta}:${corpo.idem}`)).slice(0, 32);
    const jaFeita = async () => {
      const p = await db.prepare("SELECT * FROM pedido WHERE id = ?").bind(id).first<Pedido>();
      return (
        p && {
          compra: resumo({ ...p, admin: (await ehCompraDoAdmin(db, p.id)) ? 1 : 0 }),
          repetida: true,
          saldo: await saldoDaConta(db, conta),
        }
      );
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
    // Admin: sem débito e sem conferir saldo. Os limites técnicos (tamanho da compra, limites por minuto) continuam.
    const creditos = admin ? 0 : cotacao.creditos;
    const instrucoes = admin ? [] : await debito(db, { contaId: conta, creditos, produto: "lead", referencia: id, idem: id });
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
      etiquetas: guardado.etiquetas,
      qtd: cotacao.novas.length,
      creditos,
      criada_em: agora(),
      admin: admin ? 1 : 0,
    };
    try {
      await db.batch([
        ...(admin
          ? [linhaDeAuditoria(db, admin, "compra.admin", null, { compra: id, empresas: cotacao.novas.length, creditos_nao_cobrados: cotacao.creditos })]
          : []),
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
            pedido.etiquetas,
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
        `SELECT id, versao, descricao, qtd, creditos, criada_em, ${COMPRA_DO_ADMIN} AS admin
           FROM pedido WHERE conta_id = ? ORDER BY seq DESC LIMIT 100`,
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

  /** Tudo de uma empresa que a conta já comprou, no maior nível pago. Quem não comprou recebe 404, sem dado nenhum. */
  .get("/v1/compras/empresa", async (c) => {
    const db = c.get("db");
    const uf = c.req.query("uf") ?? "";
    const linha = Number(c.req.query("l") || NaN);
    await conferirLinhas(c.env, uf, [linha]);
    const naoTem = new ErroDeUso(404, "Esta empresa ainda não foi comprada nesta conta.");
    const conta = await contaExistente(c, db);
    if (!conta) throw naoTem;
    const { versao } = await atual(c.env);
    const { results } = await db
      .prepare("SELECT * FROM pedido WHERE conta_id = ? AND versao = ? ORDER BY seq DESC")
      .bind(conta, versao)
      .all<Pedido>();
    let melhor: { pedido: Pedido; posicao: number; nivel: number } | null = null;
    for (const pedido of results) {
      const niveis = deBase64(pedido.niveis);
      let k = 0;
      for (const item of JSON.parse(pedido.itens_json) as ItemGuardado[]) {
        const linhas = descompactar(item.linhas);
        const i = item.uf === uf ? linhas.indexOf(linha) : -1;
        if (i >= 0 && niveis[k + i]! > (melhor?.nivel ?? -1)) melhor = { pedido, posicao: k + i, nivel: niveis[k + i]! };
        k += linhas.length;
      }
    }
    if (!melhor) throw naoTem;
    const { pedido, posicao, nivel } = melhor;
    const [registro] = await lerRegistros(c.env, versao, uf, [linha]);
    if (registro?.pn) throw new ErroDeUso(404, "Empresário individual (natureza 2135) não é exibido nesta rota.");
    const parte = await entregarParte(
      c.env,
      {
        versao,
        itens_json: JSON.stringify([{ uf, linhas: compactar([linha]) }]),
        niveis: paraBase64(Uint8Array.of(nivel)),
        etiquetas: paraBase64(deBase64(pedido.etiquetas).slice(posicao * 4, posicao * 4 + 4)),
      },
      0,
      await retirados(c.env, db),
      db,
    );
    if (!parte?.empresas.length) throw new ErroDeUso(404, "Esta empresa pediu para sair da base.");
    return c.json({ compra: resumo(pedido), nivel, colunas: parte.colunas, empresa: parte.empresas[0], etiqueta: parte.etiquetas[0] });
  })

  /** Uma parte do arquivo. O navegador pede de 0 até `partes` - 1 e monta o Excel ou o CSV. */
  .get("/v1/compras/:id/parte", async (c) => {
    const numero = Number(c.req.query("n") ?? 0);
    if (!Number.isSafeInteger(numero) || numero < 0) throw new ErroDeUso(400, "Parte inválida.");
    const pedido = await pedidoDoVisitante(c);
    const parte = await entregarParte(c.env, pedido, numero, await retirados(c.env, c.get("db")), c.get("db"));
    if (!parte) throw new ErroDeUso(404, "Esta parte do arquivo não existe.");
    return c.json({ compra: resumo(pedido), ...parte });
  });
