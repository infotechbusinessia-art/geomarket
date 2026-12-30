/**
 * Login admin por código (mesmo padrão do portal): e-mail allowlist + código de 6 dígitos.
 * Sessão por cookie HttpOnly; verificação em todas as rotas /api/admin.
 */

import type { AppDb } from "../db/memory.js";

const CODE_TTL_SEC = 10 * 60;
const SESSION_TTL_SEC = 12 * 60 * 60;

export function parseAdminEmails(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  for (const part of (raw ?? "").split(/[,;\s]+/)) {
    const e = part.trim().toLowerCase();
    if (e.includes("@")) set.add(e);
  }
  return set;
}

export function isAdminEmail(email: string, allowlist: Set<string>): boolean {
  return allowlist.has(email.trim().toLowerCase());
}

export function generateAdminCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  return String(n).padStart(6, "0");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashSecret(value: string): Promise<string> {
  return sha256Hex(value);
}

export async function requestAdminCode(
  db: AppDb,
  email: string,
  allowlist: Set<string>,
  opts?: { bootstrapCode?: string; returnCodigoDev?: boolean },
): Promise<
  | { ok: true; codigoDev?: string; modo?: "email" | "bootstrap" }
  | { ok: false; error: string; status: number }
> {
  const normalized = email.trim().toLowerCase();
  if (!isAdminEmail(normalized, allowlist)) {
    return { ok: false, error: "E-mail não autorizado", status: 403 };
  }
  // Sem provedor de e-mail Free: modo bootstrap (código único gerado no deploy)
  if (opts?.bootstrapCode) {
    return {
      ok: true,
      modo: "bootstrap",
      codigoDev: opts.returnCodigoDev ? undefined : undefined,
      // não devolve o bootstrap no JSON — só documenta o modo
    };
  }
  const codigo = generateAdminCode();
  const codigo_hash = await hashSecret(codigo);
  const expira_em = Math.floor(Date.now() / 1000) + CODE_TTL_SEC;
  await db
    .prepare(
      "INSERT INTO admin_login_codigo (email, codigo_hash, expira_em, tentativas) VALUES (?, ?, ?, ?)",
    )
    .bind(normalized, codigo_hash, expira_em, 0)
    .run();
  // Em desenvolvimento o código volta no JSON (sem e-mail real).
  const out: { ok: true; codigoDev?: string; modo: "email" } = { ok: true, modo: "email" };
  if (opts?.returnCodigoDev !== false) out.codigoDev = codigo;
  return out;
}

export async function verifyAdminCode(
  db: AppDb,
  email: string,
  codigo: string,
  allowlist: Set<string>,
  opts?: { bootstrapCode?: string },
): Promise<{ ok: true; token: string } | { ok: false; error: string; status: number }> {
  const normalized = email.trim().toLowerCase();
  if (!isAdminEmail(normalized, allowlist)) {
    return { ok: false, error: "E-mail não autorizado", status: 403 };
  }
  const now = Math.floor(Date.now() / 1000);
  const trimmed = codigo.trim();

  // Aceita secret ADMIN_BOOTSTRAP_CODE (modo teste seguro sem e-mail)
  if (opts?.bootstrapCode && trimmed === opts.bootstrapCode) {
    const token = [...crypto.getRandomValues(new Uint8Array(32))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const token_hash = await hashSecret(token);
    await db
      .prepare(
        "INSERT INTO admin_sessao (token_hash, email, expira_em, criada_em) VALUES (?, ?, ?, ?)",
      )
      .bind(token_hash, normalized, now + SESSION_TTL_SEC, now)
      .run();
    return { ok: true, token };
  }

  const row = await db
    .prepare("SELECT codigo_hash, expira_em, tentativas FROM admin_login_codigo WHERE email = ?")
    .bind(normalized)
    .first<{ codigo_hash: string; expira_em: number; tentativas: number }>();
  if (!row) return { ok: false, error: "Código não solicitado (ou use o bootstrap do deploy)", status: 400 };
  if (Number(row.expira_em) < now) {
    return { ok: false, error: "Código expirado", status: 401 };
  }
  if (Number(row.tentativas) >= 5) {
    return { ok: false, error: "Muitas tentativas", status: 429 };
  }
  const hash = await hashSecret(trimmed);
  if (hash !== row.codigo_hash) {
    await db
      .prepare("UPDATE admin_login_codigo SET tentativas = ? WHERE email = ?")
      .bind(Number(row.tentativas) + 1, normalized)
      .run();
    return { ok: false, error: "Código inválido", status: 401 };
  }
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const token_hash = await hashSecret(token);
  const expira_em = now + SESSION_TTL_SEC;
  await db
    .prepare(
      "INSERT INTO admin_sessao (token_hash, email, expira_em, criada_em) VALUES (?, ?, ?, ?)",
    )
    .bind(token_hash, normalized, expira_em, now)
    .run();
  return { ok: true, token };
}

export async function resolveAdminSession(
  db: AppDb,
  token: string | undefined | null,
): Promise<{ email: string } | null> {
  if (!token) return null;
  const token_hash = await hashSecret(token);
  const row = await db
    .prepare("SELECT email, expira_em FROM admin_sessao WHERE token_hash = ?")
    .bind(token_hash)
    .first<{ email: string; expira_em: number }>();
  if (!row) return null;
  if (Number(row.expira_em) < Math.floor(Date.now() / 1000)) return null;
  return { email: String(row.email) };
}

export function readSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";").map((p) => p.trim());
  for (const p of parts) {
    if (p.startsWith("gm_admin=")) return decodeURIComponent(p.slice("gm_admin=".length));
  }
  return null;
}

export function sessionCookieHeader(token: string, secure: boolean): string {
  const maxAge = SESSION_TTL_SEC;
  const parts = [
    `gm_admin=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookieHeader(secure: boolean): string {
  const parts = ["gm_admin=", "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
