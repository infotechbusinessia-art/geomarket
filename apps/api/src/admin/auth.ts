import { getCookie, setCookie } from "hono/cookie";
import { ErroDeUso, type Contexto } from "../ambiente.js";
import { conferirCodigo, enviarCodigo, lerEmail } from "../conta/codigo.js";
import { temEmail } from "../conta/email.js";
import { agora, contaExistente, sha256Hex, tokenAleatorio } from "../visitante.js";

const COOKIE = "gm_admin";
/** Sessão do admin: no máximo 12 horas, no cookie e no banco. */
const DURACAO = 12 * 3600;

function emailsAutorizados(bruto: string | undefined): Set<string> {
  return new Set(
    (bruto ?? "")
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes("@")),
  );
}

/** Envia o código por e-mail, só para quem é admin. A resposta é a mesma para qualquer endereço. */
export async function pedirCodigo(c: Contexto, bruto: unknown): Promise<void> {
  const email = lerEmail(bruto);
  if (!temEmail(c.env)) {
    throw new ErroDeUso(503, "O envio de e-mail não foi configurado. Use o código do deploy.");
  }
  if (emailsAutorizados(c.env.ADMIN_EMAILS).has(email)) await enviarCodigo(c.env, c.get("db"), email, "admin");
}

/** O código do deploy vale um único login: ao ser usado fica registrado, e o próximo só sai de `deploy.sh novo-codigo`. */
async function usarCodigoDoDeploy(c: Contexto, codigo: string): Promise<void> {
  const { ADMIN_BOOTSTRAP_CODE: esperado } = c.env;
  if (!esperado) throw new ErroDeUso(503, "O acesso ainda não foi configurado no deploy.");
  const hash = await sha256Hex(`admin:${codigo.trim().toUpperCase()}`);
  // Comparar os hashes não revela, pelo tempo de resposta, quanto do código está certo.
  if (hash !== (await sha256Hex(`admin:${esperado.trim().toUpperCase()}`))) {
    throw new ErroDeUso(401, "E-mail ou código incorreto.");
  }
  const { results } = await c
    .get("db")
    .prepare(
      "INSERT INTO admin_codigo_usado (codigo_hash, usado_em) VALUES (?, ?) ON CONFLICT (codigo_hash) DO NOTHING RETURNING codigo_hash",
    )
    .bind(hash, agora())
    .all();
  if (!results.length) {
    throw new ErroDeUso(401, "Este código já foi usado. Gere outro com ./deploy.sh novo-codigo.");
  }
}

/** Entrada com e-mail autorizado e um código: o de seis dígitos do e-mail ou o do deploy. */
export async function entrar(c: Contexto, email: string, codigo: string): Promise<string> {
  const endereco = email.trim().toLowerCase();
  if (!emailsAutorizados(c.env.ADMIN_EMAILS).has(endereco)) throw new ErroDeUso(401, "E-mail ou código incorreto.");
  const db = c.get("db");
  if (/^\s*\d{6}\s*$/.test(codigo)) await conferirCodigo(db, endereco, "admin", codigo);
  else await usarCodigoDoDeploy(c, codigo);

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

/** Identifica a sessão para o limite por minuto, sem consultar o banco. */
export const cookieDeAdmin = (c: Contexto) => getCookie(c, COOKIE) ?? "";

/**
 * E-mail do admin logado, ou null. Não lança erro: serve às rotas públicas (/api/previa, /v1/compras,
 * /v1/carteira), que continuam atendendo quem não é admin. A decisão é sempre do servidor, pela sessão
 * gravada no banco; nenhum campo enviado pelo navegador conta.
 */
export async function adminDaSessao(c: Contexto): Promise<string | null> {
  const conferido = c.get("admin");
  if (conferido) return conferido;
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const sessao = await c
    .get("db")
    .prepare("SELECT email FROM admin_sessao WHERE token_hash = ? AND expira_em > ? AND criada_em > ?")
    .bind(await sha256Hex(token), agora(), agora() - DURACAO)
    .first<{ email: string }>();
  if (!sessao || !emailsAutorizados(c.env.ADMIN_EMAILS).has(sessao.email)) return null;
  c.set("admin", sessao.email);
  return sessao.email;
}

/** E-mail do admin logado. Sem sessão, 401; com sessão só de comprador, 403. */
export async function exigirAdmin(c: Contexto): Promise<string> {
  const conferido = c.get("admin");
  if (conferido) return conferido;
  const token = getCookie(c, COOKIE);
  const sessao = token
    ? await c
        .get("db")
        .prepare("SELECT email FROM admin_sessao WHERE token_hash = ? AND expira_em > ? AND criada_em > ?")
        .bind(await sha256Hex(token), agora(), agora() - DURACAO)
        .first<{ email: string }>()
    : null;
  if (!sessao || !emailsAutorizados(c.env.ADMIN_EMAILS).has(sessao.email)) {
    if (await contaExistente(c, c.get("db"))) throw new ErroDeUso(403, "Esta área é só da administração.", { entrar: true });
    throw new ErroDeUso(401, "Entre para ver o painel.");
  }
  c.set("admin", sessao.email);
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
  // Sessões abertas antes desta versão têm o cookie em /api/admin ou em /: apaga esses também.
  gravarCookie(c, "", 0, "/api/admin");
  gravarCookie(c, "", 0, "/");
}

/**
 * Caminho "/api": o site público (/api/previa) e as rotas do admin ficam embaixo dele. As compras e a carteira
 * ficam em /v1, fora desse caminho; o site chama essas rotas pelos apelidos /api/v1/... (ver index.ts), que
 * recebem o cookie. Continua httpOnly, SameSite=Strict e Secure em https.
 */
function gravarCookie(c: Contexto, valor: string, maxAge: number, path = "/api"): void {
  setCookie(c, COOKIE, valor, {
    path,
    httpOnly: true,
    sameSite: "Strict",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge,
  });
}
