import { cleanCnpj, paraBase64, validateCnpj } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { retirar } from "../compra/optout.js";
import { exigirPessoa } from "../conta/turnstile.js";
import { atual } from "../dados/pacote.js";
import { chaveDosDados } from "../dados/registros.js";
import { agora, contaExistente, garantirConta } from "../visitante.js";

const MAX_CNPJS = 5000;
const MAX_LISTAS = 30;

export const listas = new Hono<Ctx>()
  /**
   * Etiquetas dos CNPJs do cliente, para o navegador reconhecê-los nas linhas públicas.
   * Nada do que ele envia é guardado.
   */
  .post("/v1/dedupe", async (c) => {
    const { cnpjs } = await c.req.json<{ cnpjs?: unknown }>();
    if (!Array.isArray(cnpjs) || !cnpjs.length || cnpjs.length > MAX_CNPJS) {
      throw new ErroDeUso(400, `Envie de 1 a ${MAX_CNPJS.toLocaleString("pt-BR")} CNPJs por vez.`);
    }
    const validos = [...new Set(cnpjs.map((x) => cleanCnpj(String(x))))].filter((x) => validateCnpj(x));
    const { etiqueta } = await chaveDosDados(c.env);
    const v = new DataView(new ArrayBuffer(validos.length * 4));
    validos.forEach((x, i) => v.setUint32(i * 4, etiqueta(x), true));
    return c.json({ validos: validos.length, etiquetas: paraBase64(new Uint8Array(v.buffer)) });
  })

  .post("/v1/optout", async (c) => {
    const { cnpj, pessoa } = await c.req.json<{ cnpj?: unknown; pessoa?: unknown }>();
    await exigirPessoa(c, pessoa);
    await retirar(c.env, c.get("db"), cnpj, "portal");
    return c.json({ ok: true });
  })

  .get("/v1/listas", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    if (!conta) return c.json({ listas: [] });
    const { results } = await db
      .prepare(
        "SELECT id, nome, consulta, total, versao, avisar, criada_em FROM lista WHERE conta_id = ? ORDER BY criada_em DESC",
      )
      .bind(conta)
      .all();
    return c.json({ listas: results });
  })

  .post("/v1/listas", async (c) => {
    const db = c.get("db");
    const { nome, consulta, total } = await c.req.json<{ nome?: unknown; consulta?: unknown; total?: unknown }>();
    const texto = String(consulta ?? "");
    const titulo = String(nome ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!titulo) throw new ErroDeUso(400, "Dê um nome para a lista.");
    // A consulta é o endereço da busca, sem o começo: só os caracteres que a URL aceita.
    if (!texto || texto.length > 4000 || !/^[\w.~%=&+,;:!*'()@/-]+$/.test(texto)) {
      throw new ErroDeUso(400, "Esta busca não pode ser salva. Refaça a seleção.");
    }
    const conta = await garantirConta(c, db);
    const quantas = await db
      .prepare("SELECT COUNT(*) AS n FROM lista WHERE conta_id = ?")
      .bind(conta)
      .first<{ n: number }>();
    if ((quantas?.n ?? 0) >= MAX_LISTAS) {
      throw new ErroDeUso(400, `Você já tem ${MAX_LISTAS} listas salvas. Apague uma para salvar outra.`);
    }
    const id = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO lista (id, conta_id, nome, consulta, total, versao, criada_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, conta, titulo, texto, Math.max(0, Math.floor(Number(total)) || 0), (await atual(c.env)).versao, agora())
      .all();
    return c.json({ id });
  })

  .post("/v1/listas/:id/apagar", async (c) => {
    const db = c.get("db");
    await db
      .prepare("DELETE FROM lista WHERE id = ? AND conta_id = ?")
      .bind(c.req.param("id"), await contaExistente(c, db))
      .all();
    return c.json({ ok: true });
  });
