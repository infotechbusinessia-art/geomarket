import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { jaCompradas } from "../compra/cotacao.js";
import { agora, contaExistente } from "../visitante.js";

const ESTADOS = ["em_contato", "cliente", "sem_interesse", "contato_errado"];
const MAXIMO = 200;

/**
 * Situação que o comprador dá às empresas que comprou. Guarda a etiqueta de 32 bits, não o CNPJ,
 * e não tem texto livre, para ninguém anotar ali dado pessoal de terceiros.
 */
export const acompanhamento = new Hono<Ctx>()
  .get("/v1/acompanhamento", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    if (!conta) return c.json({ itens: [] });
    const { results } = await db
      .prepare("SELECT etiqueta, estado, em FROM acompanhamento WHERE conta_id = ? ORDER BY etiqueta")
      .bind(conta)
      .all();
    return c.json({ itens: results });
  })

  /** `estado: "novo"` volta ao começo, que é não ter linha. */
  .post("/v1/acompanhamento", async (c) => {
    const db = c.get("db");
    const { etiquetas, estado } = await c.req.json<{ etiquetas?: unknown; estado?: unknown }>();
    if (!Array.isArray(etiquetas) || !etiquetas.length || etiquetas.length > MAXIMO) {
      throw new ErroDeUso(400, `Escolha de 1 a ${MAXIMO} empresas por vez.`);
    }
    if (estado !== "novo" && !ESTADOS.includes(String(estado))) throw new ErroDeUso(400, "Situação desconhecida.");
    const conta = await contaExistente(c, db);
    if (!conta) throw new ErroDeUso(401, "Entre com seu e-mail para continuar.", { entrar: true });
    const minhas = await jaCompradas(db, conta);
    if (!etiquetas.every((e) => minhas.has(e as number))) throw new ErroDeUso(404, "Você só acompanha empresas que comprou.");
    const lista = JSON.stringify([...new Set(etiquetas)]);
    if (estado === "novo") {
      await db.prepare("DELETE FROM acompanhamento WHERE conta_id = ? AND etiqueta IN (SELECT value FROM json_each(?))").bind(conta, lista).all();
    } else {
      await db
        .prepare(
          `INSERT INTO acompanhamento (conta_id, etiqueta, estado, em) SELECT ?1, value, ?2, ?3 FROM json_each(?4) WHERE true
           ON CONFLICT (conta_id, etiqueta) DO UPDATE SET estado = excluded.estado, em = excluded.em`,
        )
        .bind(conta, estado, agora(), lista)
        .all();
    }
    return c.json({ ok: true });
  });
