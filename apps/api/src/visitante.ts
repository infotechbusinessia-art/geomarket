import { CREDITOS_BONUS } from "@infotech/core";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { BancoMedido } from "./db/medido.js";
import { loteDeCredito } from "./wallet.js";

const COOKIE = "gm_visitante";
const TOKEN = /^[0-9a-f]{64}$/;

export function agora(): number {
  return Math.floor(Date.now() / 1000);
}

export async function sha256Hex(texto: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return hex(new Uint8Array(digest));
}

export function tokenAleatorio(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** O banco guarda só o hash: quem lê a tabela não consegue se passar pelo visitante. */
async function contaDoToken(token: string): Promise<string> {
  return `v_${(await sha256Hex(token)).slice(0, 32)}`;
}

/** Conta do visitante, se ele já tiver uma. Não grava nada. */
export async function contaExistente(c: Context, db: BancoMedido): Promise<string | null> {
  const token = getCookie(c, COOKIE);
  if (!token || !TOKEN.test(token)) return null;
  const id = await contaDoToken(token);
  const conta = await db.prepare("SELECT id FROM conta WHERE id = ?").bind(id).first();
  return conta ? id : null;
}

/** Conta do visitante, criada com o bônus na primeira ação que precisa dela. */
export async function garantirConta(c: Context, db: BancoMedido): Promise<string> {
  const existente = await contaExistente(c, db);
  if (existente) return existente;

  const token = tokenAleatorio();
  const id = await contaDoToken(token);
  await db.batch([
    db
      .prepare("INSERT INTO conta (id, cnpj, razao, plano, criada_em) VALUES (?, ?, ?, 'avulso', ?)")
      .bind(id, `teste:${id}`, "Visitante da versão de teste", agora()),
    ...loteDeCredito(db, {
      contaId: id,
      loteId: `bonus:${id}`,
      origem: "bonus",
      produto: "bonus",
      creditos: CREDITOS_BONUS,
      diasValidade: 30,
    }),
  ]);
  setCookie(c, COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge: 180 * 86400,
  });
  return id;
}
