import { getCookie, setCookie } from "hono/cookie";
import { ErroDeUso, type Contexto } from "../ambiente.js";
import { agora, sha256Hex, tokenAleatorio } from "../visitante.js";

const COOKIE = "gm_admin";
const DURACAO = 7 * 86400;

function emailsAutorizados(bruto: string | undefined): Set<string> {
  return new Set(
    (bruto ?? "")
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes("@")),
  );
}

/**
 * Entrada com e-mail autorizado + código do deploy. O código vale um único login: ao ser
 * usado fica registrado no banco, e o próximo só sai de `deploy.sh novo-codigo`.
 */
export async function entrar(c: Contexto, email: string, codigo: string): Promise<string> {
  const { ADMIN_BOOTSTRAP_CODE: esperado, ADMIN_EMAILS } = c.env;
  if (!esperado) throw new ErroDeUso(503, "O acesso ainda não foi configurado no deploy.");

  const endereco = email.trim().toLowerCase();
  const hash = await sha256Hex(`admin:${codigo.trim().toUpperCase()}`);
  // Comparar os hashes não revela, pelo tempo de resposta, quanto do código está certo.
  const correto = hash === (await sha256Hex(`admin:${esperado.trim().toUpperCase()}`));
  if (!correto || !emailsAutorizados(ADMIN_EMAILS).has(endereco)) {
    throw new ErroDeUso(401, "E-mail ou código incorreto.");
  }

  const db = c.get("db");
  const { results } = await db
    .prepare(
      "INSERT INTO admin_codigo_usado (codigo_hash, usado_em) VALUES (?, ?) ON CONFLICT (codigo_hash) DO NOTHING RETURNING codigo_hash",
    )
    .bind(hash, agora())
    .all();
  if (!results.length) {
    throw new ErroDeUso(401, "Este código já foi usado. Gere outro com ./deploy.sh novo-codigo.");
  }

  const token = tokenAleatorio();
  await db
    .prepare(
      "INSERT INTO admin_sessao (token_hash, email, expira_em, criada_em) VALUES (?, ?, ?, ?)",
    )
    .bind(await sha256Hex(token), endereco, agora() + DURACAO, agora())
    .all();
  gravarCookie(c, token, DURACAO);
  return endereco;
}

/** E-mail do admin logado; recusa a requisição se não houver sessão válida. */
export async function exigirAdmin(c: Contexto): Promise<string> {
  const token = getCookie(c, COOKIE);
  const sessao = token
    ? await c
        .get("db")
        .prepare("SELECT email FROM admin_sessao WHERE token_hash = ? AND expira_em > ?")
        .bind(await sha256Hex(token), agora())
        .first<{ email: string }>()
    : null;
  if (!sessao || !emailsAutorizados(c.env.ADMIN_EMAILS).has(sessao.email)) {
    throw new ErroDeUso(401, "Entre para ver o painel.");
  }
  return sessao.email;
}

export async function sair(c: Contexto): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) {
    await c
      .get("db")
      .prepare("DELETE FROM admin_sessao WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .all();
  }
  gravarCookie(c, "", 0);
}

function gravarCookie(c: Contexto, valor: string, maxAge: number): void {
  setCookie(c, COOKIE, valor, {
    path: "/api/admin",
    httpOnly: true,
    sameSite: "Strict",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge,
  });
}
