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

/** Janela em que as consultas de nomes do admin viram uma linha só na auditoria. */
export const JANELA_NOMES_VER = 600;

/**
 * nomes.ver agregado: uma linha por admin a cada 10 minutos, atualizada a cada consulta (sem migração).
 * Guarda só contagens, nenhum nome nem CNPJ. Se a auditoria falhar, a consulta segue: é só registro.
 */
export async function registrarNomesVistos(
  db: BancoMedido,
  por: string,
  dados: { uf: string; empresas: number; abertos: number },
): Promise<void> {
  try {
    const em = agora();
    const janela = em - (em % JANELA_NOMES_VER);
    const atual = await db
      .prepare(
        "SELECT id, para FROM admin_auditoria WHERE acao = 'nomes.ver' AND por = ? AND em >= ? ORDER BY id DESC LIMIT 1",
      )
      .bind(por, janela)
      .first<{ id: number; para: string | null }>();
    if (atual) {
      let antes: { consultas?: number; empresas?: number; abertos?: number; ufs?: string[] } = {};
      try {
        antes = JSON.parse(atual.para ?? "{}") ?? {};
      } catch {
        antes = {};
      }
      const ufs = new Set(Array.isArray(antes.ufs) ? antes.ufs : []);
      ufs.add(dados.uf);
      const para = {
        janela_min: JANELA_NOMES_VER / 60,
        consultas: (antes.consultas ?? 1) + 1,
        empresas: (antes.empresas ?? 0) + dados.empresas,
        abertos: (antes.abertos ?? 0) + dados.abertos,
        ufs: [...ufs].slice(0, 27),
      };
      await db.prepare("UPDATE admin_auditoria SET para = ? WHERE id = ?").bind(JSON.stringify(para), atual.id).all();
      return;
    }
    await linhaDeAuditoria(db, por, "nomes.ver", null, {
      janela_min: JANELA_NOMES_VER / 60,
      consultas: 1,
      empresas: dados.empresas,
      abertos: dados.abertos,
      ufs: [dados.uf],
    }).all();
  } catch (erro) {
    console.error("auditoria não gravada", "nomes.ver", erro);
  }
}
