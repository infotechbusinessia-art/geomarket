import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { conferirCodigo, enviarCodigo, lerEmail } from "../conta/codigo.js";
import { temEmail } from "../conta/email.js";
import { exigirPessoa } from "../conta/turnstile.js";
import type { BancoMedido } from "../db/medido.js";
import { abrirConta, abrirSessao, agora, contaExistente, encerrarSessao, garantirConta, sha256Hex, tokenAleatorio } from "../visitante.js";

/** Sem 0, O, 1, I e L, que se confundem ao copiar à mão. */
const LETRAS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const hashDoAcesso = (codigo: string) => sha256Hex(`acesso:${codigo.toUpperCase().replace(/[^A-Z0-9]/g, "")}`);

function codigoPessoal(): string {
  // Bytes acima do maior múltiplo de 31 são descartados: todas as letras saem com a mesma chance.
  const letras: string[] = [];
  while (letras.length < 20) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && letras.length < 20) letras.push(LETRAS[b % LETRAS.length]!);
    }
  }
  return letras.join("").replace(/(.{5})(?=.)/g, "$1-");
}

/** Leva para a conta do e-mail o que foi comprado antes de entrar. O bônus do aparelho não se soma. */
async function juntarContas(db: BancoMedido, de: string, para: string): Promise<void> {
  if (de === para) return;
  const dona = await db.prepare("SELECT email FROM conta_email WHERE conta_id = ? LIMIT 1").bind(de).first();
  if (dona) return;
  await db.batch([
    db
      .prepare(
        "UPDATE pedido SET conta_id = ?1, seq = seq + (SELECT COALESCE(MAX(seq), 0) FROM pedido WHERE conta_id = ?1) WHERE conta_id = ?2",
      )
      .bind(para, de),
    db.prepare("UPDATE credito_lote SET conta_id = ?1 WHERE conta_id = ?2 AND origem <> 'bonus'").bind(para, de),
    db.prepare("UPDATE ledger SET conta_id = ?1 WHERE conta_id = ?2 AND lote_id NOT LIKE 'bonus:%'").bind(para, de),
    db.prepare("UPDATE pagamento SET conta_id = ?1 WHERE conta_id = ?2").bind(para, de),
    db.prepare("UPDATE lista SET conta_id = ?1 WHERE conta_id = ?2").bind(para, de),
    db.prepare("UPDATE OR IGNORE acompanhamento SET conta_id = ?1 WHERE conta_id = ?2").bind(para, de),
  ]);
}

export const conta = new Hono<Ctx>()
  .get("/v1/conta", async (c) => {
    const db = c.get("db");
    const id = await contaExistente(c, db);
    const email = id
      ? await db.prepare("SELECT email FROM conta_email WHERE conta_id = ? LIMIT 1").bind(id).first<{ email: string }>()
      : null;
    return c.json({
      login: temEmail(c.env) ? "email" : "aparelho",
      email: email?.email ?? null,
      aberta: Boolean(id),
      turnstile: c.env.TURNSTILE_SECRET ? (c.env.TURNSTILE_SITE_KEY ?? null) : null,
    });
  })

  .post("/v1/entrar/codigo", async (c) => {
    const { email, pessoa } = await c.req.json<{ email?: unknown; pessoa?: unknown }>();
    const endereco = lerEmail(email);
    if (!temEmail(c.env)) {
      throw new ErroDeUso(503, "O acesso por e-mail ainda não foi ligado. Use o código pessoal da conta.");
    }
    await exigirPessoa(c, pessoa);
    await enviarCodigo(c.env, c.get("db"), endereco, "cliente");
    return c.json({ ok: true });
  })

  .post("/v1/entrar", async (c) => {
    const db = c.get("db");
    const { email, codigo } = await c.req.json<{ email?: unknown; codigo?: unknown }>();
    const endereco = lerEmail(email);
    await conferirCodigo(db, endereco, "cliente", codigo);

    const doAparelho = await contaExistente(c, db);
    const existente = await db
      .prepare("SELECT conta_id FROM conta_email WHERE email = ?")
      .bind(endereco)
      .first<{ conta_id: string }>();
    let id = existente?.conta_id;
    if (id) {
      if (doAparelho) await juntarContas(db, doAparelho, id);
    } else {
      const semDono =
        doAparelho && !(await db.prepare("SELECT email FROM conta_email WHERE conta_id = ?").bind(doAparelho).first());
      id = semDono ? doAparelho : `c_${tokenAleatorio().slice(0, 32)}`;
      await db.batch([
        ...(semDono ? [] : abrirConta(db, id)),
        db.prepare("INSERT INTO conta_email (email, conta_id, confirmado_em) VALUES (?, ?, ?)").bind(endereco, id, agora()),
      ]);
    }
    await abrirSessao(c, db, id);
    return c.json({ email: endereco });
  })

  /** Código pessoal: abre esta conta em outro aparelho. Aparece uma vez; gerar outro invalida o anterior. */
  .post("/v1/conta/codigo-pessoal", async (c) => {
    const db = c.get("db");
    const id = await garantirConta(c, db);
    const codigo = codigoPessoal();
    await db
      .prepare(
        `INSERT INTO acesso (conta_id, codigo_hash, criado_em) VALUES (?, ?, ?)
         ON CONFLICT (conta_id) DO UPDATE SET codigo_hash = excluded.codigo_hash, criado_em = excluded.criado_em`,
      )
      .bind(id, await hashDoAcesso(codigo), agora())
      .all();
    return c.json({ codigo });
  })

  .post("/v1/entrar/codigo-pessoal", async (c) => {
    const db = c.get("db");
    const { codigo, pessoa } = await c.req.json<{ codigo?: unknown; pessoa?: unknown }>();
    await exigirPessoa(c, pessoa);
    const achada = await db
      .prepare("SELECT conta_id FROM acesso WHERE codigo_hash = ?")
      .bind(await hashDoAcesso(String(codigo ?? "")))
      .first<{ conta_id: string }>();
    if (!achada) throw new ErroDeUso(401, "Código não encontrado. Confira se digitou as 20 letras e números.");
    await abrirSessao(c, db, achada.conta_id);
    return c.json({ ok: true });
  })

  .post("/v1/sair", async (c) => {
    await encerrarSessao(c, c.get("db"));
    return c.json({ ok: true });
  });
