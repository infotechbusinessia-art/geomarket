/**
 * Aprova Pix mock in-process — sem fetch HTTP (evita erro 1042 em *.workers.dev).
 */
import type { PacoteId } from "@infotech/core";
import type { AppDb } from "../db/memory.js";
import { creditLote, getSaldo, packageMeta } from "../wallet.js";

export async function approveMockPayment(
  db: AppDb,
  pag: { id: string; externo_id: string; pacote: PacoteId; conta_id: string },
): Promise<{ ok: true; credited: boolean; saldo: number; duplicated: boolean }> {
  await db
    .prepare("UPDATE pagamento SET status = ?, atualizado_em = ? WHERE externo_id = ?")
    .bind("approved", Math.floor(Date.now() / 1000), pag.externo_id)
    .run();
  const meta = packageMeta(pag.pacote);
  const result = await creditLote(db, {
    contaId: pag.conta_id,
    origem: "compra",
    creditos: meta.credits,
    diasValidade: 365,
    pagamentoId: pag.id,
    idem: `pix:${pag.externo_id}`,
    produto: `pacote_${pag.pacote}`,
  });
  return {
    ok: true,
    credited: !result.duplicated,
    duplicated: result.duplicated,
    saldo: await getSaldo(db, pag.conta_id),
  };
}
