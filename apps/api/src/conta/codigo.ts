import { ErroDeUso, type Env } from "../ambiente.js";
import type { BancoMedido } from "../db/medido.js";
import { agora, sha256Hex } from "../visitante.js";
import { enviarEmail } from "./email.js";

const VALIDADE = 10 * 60;
const TENTATIVAS = 5;
const ENVIOS_POR_HORA = 3;

export type Finalidade = "cliente" | "admin";

export function lerEmail(bruto: unknown): string {
  const email = String(bruto ?? "").trim().toLowerCase();
  if (email.length > 200 || !/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/.test(email)) {
    throw new ErroDeUso(400, "Confira o e-mail.");
  }
  return email;
}

const resumo = (email: string, finalidade: Finalidade, codigo: string) => sha256Hex(`${finalidade}:${email}:${codigo}`);

/** Cria e envia um código de 6 dígitos. No máximo três por hora para o mesmo e-mail. */
export async function enviarCodigo(env: Env, db: BancoMedido, email: string, finalidade: Finalidade): Promise<void> {
  const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
  const ts = agora();
  const gravado = await db
    .prepare(
      `INSERT INTO login_codigo (email, finalidade, codigo_hash, expira_em, janela) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (email, finalidade) DO UPDATE SET
         codigo_hash = excluded.codigo_hash, expira_em = excluded.expira_em, tentativas = 0,
         enviados = CASE WHEN janela < ?5 - 3600 THEN 1 ELSE enviados + 1 END,
         janela = CASE WHEN janela < ?5 - 3600 THEN ?5 ELSE janela END
       WHERE janela < ?5 - 3600 OR enviados < ?6
       RETURNING enviados`,
    )
    .bind(email, finalidade, await resumo(email, finalidade, codigo), ts + VALIDADE, ts, ENVIOS_POR_HORA)
    .first();
  if (!gravado) throw new ErroDeUso(429, "Já enviamos três códigos para este e-mail. Tente de novo em uma hora.");
  await enviarEmail(env, {
    para: email,
    assunto: `${codigo} é o seu código do Geo Market`,
    texto: `Seu código de acesso ao Geo Market é ${codigo}. Ele vale por 10 minutos e só pode ser usado uma vez.\n\nSe não foi você que pediu, ignore esta mensagem.`,
  });
}

/** Consome o código. Cada tentativa conta antes da comparação, então tentar em paralelo não ajuda. */
export async function conferirCodigo(db: BancoMedido, email: string, finalidade: Finalidade, codigo: unknown): Promise<void> {
  const erro = new ErroDeUso(401, "Código incorreto ou vencido. Peça outro.");
  const linha = await db
    .prepare(
      `UPDATE login_codigo SET tentativas = tentativas + 1
        WHERE email = ? AND finalidade = ? AND expira_em > ? AND tentativas < ? RETURNING codigo_hash`,
    )
    .bind(email, finalidade, agora(), TENTATIVAS)
    .first<{ codigo_hash: string }>();
  const digitado = String(codigo ?? "").replace(/\D/g, "");
  if (!linha || linha.codigo_hash !== (await resumo(email, finalidade, digitado))) throw erro;
  const usado = await db
    .prepare("UPDATE login_codigo SET expira_em = 0 WHERE email = ? AND finalidade = ? AND codigo_hash = ? AND expira_em > 0 RETURNING email")
    .bind(email, finalidade, linha.codigo_hash)
    .first();
  if (!usado) throw erro;
}
