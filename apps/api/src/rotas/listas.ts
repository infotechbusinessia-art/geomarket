import { cleanCnpj, validateCnpj } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { agora } from "../visitante.js";

const MAX_CNPJS = 5000;

export const listas = new Hono<Ctx>()
  /** Compara a base do cliente com a do portal. Nada do que ele envia é guardado. */
  .post("/v1/dedupe", async (c) => {
    const { cnpjs } = await c.req.json<{ cnpjs?: unknown }>();
    if (!Array.isArray(cnpjs) || !cnpjs.length || cnpjs.length > MAX_CNPJS) {
      throw new ErroDeUso(400, `Envie de 1 a ${MAX_CNPJS} CNPJs por vez.`);
    }
    const validos = [...new Set(cnpjs.map((x) => cleanCnpj(String(x))))].filter((x) =>
      validateCnpj(x),
    );
    const { results } = await c
      .get("db")
      .prepare(
        `SELECT v.lead_id AS id, v.municipio, v.cnae, v.pessoa_natural AS ei
           FROM entrega_lead e JOIN vitrine_lead v ON v.lead_id = e.lead_id
          WHERE e.cnpj IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(validos))
      .all<{ id: number; municipio: number; cnae: string; ei: number }>();
    return c.json({ validos: validos.length, encontradas: results });
  })

  .post("/v1/optout", async (c) => {
    const { cnpj } = await c.req.json<{ cnpj?: unknown }>();
    const limpo = cleanCnpj(String(cnpj ?? ""));
    if (!validateCnpj(limpo)) throw new ErroDeUso(400, "Confira o CNPJ: ele não é válido.");
    const db = c.get("db");
    await db.batch([
      db
        .prepare(
          "INSERT INTO optout (cnpj, escopo, pedido_em, canal) VALUES (?, 'tudo', ?, 'portal') ON CONFLICT (cnpj) DO NOTHING",
        )
        .bind(limpo, agora()),
      db
        .prepare(
          "UPDATE vitrine_lead SET oculto = 1 WHERE lead_id = (SELECT lead_id FROM entrega_lead WHERE cnpj = ?)",
        )
        .bind(limpo),
    ]);
    return c.json({ ok: true });
  });
