import { CREDITOS_BONUS } from "@infotech/core";
import { getCookie, setCookie } from "hono/cookie";
import { ErroDeUso, type Contexto } from "./ambiente.js";
import { temEmail } from "./conta/email.js";
import type { BancoMedido, ConsultaMedida } from "./db/medido.js";
import { loteDeCredito } from "./wallet.js";

const COOKIE = "gm_visitante";
const TOKEN = /^[0-9a-f]{64}$/;
const DURACAO = 180 * 86400;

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

/** Conta aberta neste navegador, por sessão ou pelo cookie com que ela nasceu. Não grava nada. */
export async function contaExistente(c: Contexto, db: BancoMedido): Promise<string | null> {
  const token = getCookie(c, COOKIE);
  if (!token || !TOKEN.test(token)) return null;
  const linha = await db
    .prepare(
      `SELECT conta_id AS id FROM sessao WHERE token_hash = ?1 AND expira_em > ?2
       UNION ALL SELECT id FROM conta WHERE id = ?3 LIMIT 1`,
    )
    .bind(await sha256Hex(token), agora(), await contaDoToken(token))
    .first<{ id: string }>();
  return linha?.id ?? null;
}

/** Instruções que abrem uma conta nova com os créditos de boas-vindas. */
export function abrirConta(db: BancoMedido, id: string): ConsultaMedida[] {
  return [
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
  ];
}

/**
 * Conta do navegador. Sem envio de e-mail configurado, nasce na primeira ação que precisa dela;
 * com e-mail, só quem confirmou o endereço tem conta (e recebe o bônus uma vez).
 */
export async function garantirConta(c: Contexto, db: BancoMedido): Promise<string> {
  const existente = await contaExistente(c, db);
  if (existente) return existente;
  if (temEmail(c.env)) throw new ErroDeUso(401, "Entre com seu e-mail para continuar.", { entrar: true });
  const token = tokenAleatorio();
  const id = await contaDoToken(token);
  await db.batch(abrirConta(db, id));
  gravarCookie(c, token, DURACAO);
  return id;
}

/**
 * Conta do navegador para uma compra do admin: o admin já entrou com o próprio código, então não precisa
 * confirmar e-mail de cliente. Só é chamada depois de adminDaSessao confirmar a sessão.
 */
export async function garantirContaDoAdmin(c: Contexto, db: BancoMedido): Promise<string> {
  const existente = await contaExistente(c, db);
  if (existente) return existente;
  const token = tokenAleatorio();
  const id = await contaDoToken(token);
  await db.batch(abrirConta(db, id));
  gravarCookie(c, token, DURACAO);
  return id;
}

export async function abrirSessao(c: Contexto, db: BancoMedido, contaId: string): Promise<void> {
  const token = tokenAleatorio();
  await db
    .prepare("INSERT INTO sessao (token_hash, conta_id, criada_em, expira_em) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), contaId, agora(), agora() + DURACAO)
    .all();
  gravarCookie(c, token, DURACAO);
}

export async function encerrarSessao(c: Contexto, db: BancoMedido): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) await db.prepare("DELETE FROM sessao WHERE token_hash = ?").bind(await sha256Hex(token)).all();
  gravarCookie(c, "", 0);
}

function gravarCookie(c: Contexto, valor: string, maxAge: number): void {
  setCookie(c, COOKIE, valor, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge,
  });
}
