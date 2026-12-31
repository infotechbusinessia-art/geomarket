import { ErroDeUso } from "../ambiente.js";
import type { BancoMedido, ConsultaMedida } from "../db/medido.js";
import { agora } from "../visitante.js";

/** Instrução para gravar junto com a mudança, na mesma transação: ou as duas valem, ou nenhuma. */
export function linhaDeAuditoria(db: BancoMedido, por: string, acao: string, de: unknown, para: unknown): ConsultaMedida {
  return db
    .prepare("INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES (?, ?, ?, ?, ?)")
    .bind(agora(), por, acao, JSON.stringify(de ?? null), JSON.stringify(para ?? null));
}

/** Para contagens e botões do painel: sem a auditoria, eles continuam funcionando. */
export async function registrarAuditoria(db: BancoMedido, por: string, acao: string, de: unknown, para: unknown): Promise<void> {
  try {
    await linhaDeAuditoria(db, por, acao, de, para).all();
  } catch (erro) {
    console.error("auditoria não gravada", acao, erro);
  }
}

const FORA_DO_AR = "A auditoria está fora do ar, então nenhum dado de empresa é mostrado nem alterado. Tente de novo em instantes.";

/** Para dado de empresa: se a consulta não ficar registrada, o dado não sai. */
export async function exigirAuditoria(db: BancoMedido, por: string, acao: string, para: unknown): Promise<void> {
  try {
    await linhaDeAuditoria(db, por, acao, null, para).all();
  } catch (erro) {
    console.error("auditoria não gravada", acao, erro);
    throw new ErroDeUso(503, FORA_DO_AR);
  }
}

/** Mudança em dado de empresa, na mesma transação do registro dela. */
export async function gravarComAuditoria(
  db: BancoMedido,
  mudancas: ConsultaMedida[],
  registro: { por: string; acao: string; de: unknown; para: unknown },
): Promise<void> {
  try {
    await db.batch([linhaDeAuditoria(db, registro.por, registro.acao, registro.de, registro.para), ...mudancas]);
  } catch (erro) {
    console.error("mudança não gravada", registro.acao, erro);
    throw new ErroDeUso(503, FORA_DO_AR);
  }
}
