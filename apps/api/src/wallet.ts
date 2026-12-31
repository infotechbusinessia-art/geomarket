import type { BancoMedido, ConsultaMedida } from "./db/medido.js";

export type Origem = "compra" | "bonus" | "assinatura";

const agora = () => Math.floor(Date.now() / 1000);

/**
 * Instruções que creditam um lote. O id do lote é fixo por origem (pagamento ou bônus):
 * repetir o crédito viola a chave primária e desfaz a transação, então nunca soma duas vezes.
 */
export function loteDeCredito(
  db: BancoMedido,
  l: {
    contaId: string;
    loteId: string;
    origem: Origem;
    produto: string;
    creditos: number;
    diasValidade: number;
    pagamentoId?: string;
  },
): ConsultaMedida[] {
  const ts = agora();
  return [
    db
      .prepare(
        "INSERT INTO credito_lote (id, conta_id, origem, inicial, restante, expira_em, pagamento_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        l.loteId,
        l.contaId,
        l.origem,
        l.creditos,
        l.creditos,
        ts + l.diasValidade * 86400,
        l.pagamentoId ?? null,
      ),
    db
      .prepare(
        "INSERT INTO ledger (id, conta_id, lote_id, delta, tipo, produto, referencia, idem, criado_em) VALUES (?, ?, ?, ?, 'credito', ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        l.contaId,
        l.loteId,
        l.creditos,
        l.produto,
        l.pagamentoId ?? null,
        l.loteId,
        ts,
      ),
  ];
}

export async function saldoDaConta(db: BancoMedido, contaId: string): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COALESCE(SUM(restante), 0) AS saldo FROM credito_lote WHERE conta_id = ? AND restante > 0 AND expira_em > ?",
    )
    .bind(contaId, agora())
    .first<{ saldo: number }>();
  return Number(row?.saldo ?? 0);
}

/**
 * Instruções que debitam a conta, gastando primeiro o que vence antes. Devolve null se o
 * saldo não cobre. A restrição `restante >= 0` derruba a transação se outra compra
 * simultânea já tiver usado o mesmo lote.
 */
export async function debito(
  db: BancoMedido,
  d: { contaId: string; creditos: number; produto: string; referencia: string; idem: string },
): Promise<ConsultaMedida[] | null> {
  const { results: lotes } = await db
    .prepare(
      "SELECT id, restante FROM credito_lote WHERE conta_id = ? AND restante > 0 AND expira_em > ? ORDER BY expira_em",
    )
    .bind(d.contaId, agora())
    .all<{ id: string; restante: number }>();

  const instrucoes: ConsultaMedida[] = [];
  let falta = d.creditos;
  for (const lote of lotes) {
    if (falta <= 0) break;
    const usa = Math.min(lote.restante, falta);
    falta -= usa;
    instrucoes.push(
      db.prepare("UPDATE credito_lote SET restante = restante - ? WHERE id = ?").bind(usa, lote.id),
      db
        .prepare(
          "INSERT INTO ledger (id, conta_id, lote_id, delta, tipo, produto, referencia, idem, criado_em) VALUES (?, ?, ?, ?, 'debito', ?, ?, ?, ?)",
        )
        .bind(
          crypto.randomUUID(),
          d.contaId,
          lote.id,
          -usa,
          d.produto,
          d.referencia,
          d.idem,
          agora(),
        ),
    );
  }
  return falta > 0 ? null : instrucoes;
}
