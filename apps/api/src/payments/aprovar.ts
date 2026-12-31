import { CREDIT_PACKAGES, type PacoteId } from "@infotech/core";
import type { BancoMedido } from "../db/medido.js";
import { loteDeCredito } from "../wallet.js";

export type Pagamento = {
  id: string;
  conta_id: string;
  externo_id: string;
  pacote: PacoteId;
  status: string;
};

/** Marca o pagamento como aprovado e credita o pacote uma única vez. */
export async function aprovarPagamento(
  db: BancoMedido,
  pag: Pagamento,
): Promise<{ credited: boolean; duplicated: boolean }> {
  if (pag.status === "approved") return { credited: false, duplicated: true };
  const loteId = `pix:${pag.externo_id}`;
  try {
    await db.batch([
      db
        .prepare("UPDATE pagamento SET status = 'approved', atualizado_em = ? WHERE id = ?")
        .bind(Math.floor(Date.now() / 1000), pag.id),
      ...loteDeCredito(db, {
        contaId: pag.conta_id,
        loteId,
        origem: "compra",
        produto: `pacote_${pag.pacote}`,
        creditos: CREDIT_PACKAGES[pag.pacote].credits,
        diasValidade: 365,
        pagamentoId: pag.id,
      }),
    ]);
  } catch (err) {
    const lote = await db.prepare("SELECT id FROM credito_lote WHERE id = ?").bind(loteId).first();
    if (lote) return { credited: false, duplicated: true };
    throw err;
  }
  return { credited: true, duplicated: false };
}
