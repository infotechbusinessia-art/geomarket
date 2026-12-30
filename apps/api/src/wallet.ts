import {
  CREDIT_PACKAGES,
  LEVEL_CREDITS,
  PESSOA_NATURAL_CREDITS,
  type Nivel,
  type PacoteId,
} from "@infotech/core";
import type { AppDb } from "./db/memory.js";

function now() {
  return Math.floor(Date.now() / 1000);
}

export async function ensureDemoAccount(db: AppDb, contaId = "conta-demo") {
  const existing = await db
    .prepare("SELECT id FROM conta WHERE id = ?")
    .bind(contaId)
    .first();
  if (existing) return contaId;

  const ts = now();
  await db
    .prepare(
      "INSERT INTO conta (id, cnpj, razao, plano, criada_em) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(contaId, "12ABC34501DE35", "Distribuidora Demo Food SP", "avulso", ts)
    .run();
  await db
    .prepare(
      "INSERT INTO membro (conta_id, usuario_id, papel, teto_dia_cr) VALUES (?, ?, ?, ?)",
    )
    .bind(contaId, "user-demo", "admin", null)
    .run();
  // Bônus de cadastro: 25 créditos / 30 dias
  await creditLote(db, {
    contaId,
    origem: "bonus",
    creditos: 25,
    diasValidade: 30,
    pagamentoId: null,
    idem: `bonus:${contaId}`,
    usuarioId: "user-demo",
  });
  return contaId;
}

export async function getSaldo(db: AppDb, contaId: string): Promise<number> {
  const row = await db
    .prepare("SELECT SUM(restante) as saldo FROM credito_lote WHERE conta_id = ? AND restante > 0")
    .bind(contaId)
    .first<{ saldo: number | null }>();
  return Number(row?.saldo ?? 0);
}

export async function creditLote(
  db: AppDb,
  input: {
    contaId: string;
    origem: "compra" | "bonus" | "assinatura" | "estorno" | "ajuste";
    creditos: number;
    diasValidade: number;
    pagamentoId: string | null;
    idem: string;
    usuarioId?: string;
    produto?: string;
  },
) {
  const existing = await db
    .prepare("SELECT id FROM ledger WHERE conta_id = ? AND idem = ?")
    .bind(input.contaId, input.idem)
    .first();
  if (existing) return { duplicated: true as const };

  const loteId = crypto.randomUUID();
  const ts = now();
  await db
    .prepare(
      "INSERT INTO credito_lote (id, conta_id, origem, inicial, restante, expira_em, pagamento_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      loteId,
      input.contaId,
      input.origem,
      input.creditos,
      input.creditos,
      ts + input.diasValidade * 86400,
      input.pagamentoId,
    )
    .run();
  await db
    .prepare(
      "INSERT INTO ledger (id, conta_id, usuario_id, lote_id, delta, tipo, produto, referencia, idem, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      crypto.randomUUID(),
      input.contaId,
      input.usuarioId ?? null,
      loteId,
      input.creditos,
      "credito",
      input.produto ?? input.origem,
      input.pagamentoId,
      input.idem,
      ts,
    )
    .run();
  return { duplicated: false as const, loteId };
}

export async function debitCredits(
  db: AppDb,
  input: {
    contaId: string;
    usuarioId: string;
    creditos: number;
    produto: string;
    referencia: string;
    idem: string;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const already = await db
    .prepare("SELECT id FROM ledger WHERE conta_id = ? AND idem = ?")
    .bind(input.contaId, input.idem)
    .first();
  if (already) return { ok: true };

  const saldo = await getSaldo(db, input.contaId);
  if (saldo < input.creditos) {
    return { ok: false, error: "Saldo insuficiente" };
  }

  const lotes = await db
    .prepare(
      "SELECT id, restante FROM credito_lote WHERE conta_id = ? AND restante > 0 ORDER BY expira_em ASC",
    )
    .bind(input.contaId)
    .all<{ id: string; restante: number }>();

  let remaining = input.creditos;
  const ts = now();
  for (const lote of lotes.results) {
    if (remaining <= 0) break;
    const take = Math.min(Number(lote.restante), remaining);
    await db
      .prepare("UPDATE credito_lote SET restante = ? WHERE id = ?")
      .bind(Number(lote.restante) - take, lote.id)
      .run();
    await db
      .prepare(
        "INSERT INTO ledger (id, conta_id, usuario_id, lote_id, delta, tipo, produto, referencia, idem, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        input.contaId,
        input.usuarioId,
        lote.id,
        -take,
        "debito",
        input.produto,
        input.referencia,
        input.idem,
        ts,
      )
      .run();
    remaining -= take;
  }
  if (remaining > 0) return { ok: false, error: "Saldo insuficiente" };
  return { ok: true };
}

export function creditsForLead(nivel: Nivel, pessoaNatural: boolean): number {
  if (pessoaNatural) return PESSOA_NATURAL_CREDITS;
  return LEVEL_CREDITS[nivel];
}

export function packageMeta(pacoteId: PacoteId) {
  return CREDIT_PACKAGES[pacoteId];
}
