import { cleanCnpj, validateCnpj } from "@infotech/core";
import { ErroDeUso, type Env } from "../ambiente.js";
import { chaveDosDados } from "../dados/registros.js";
import type { BancoMedido } from "../db/medido.js";
import { apagarEmpresa } from "../enriquecimento/lote.js";
import { agora } from "../visitante.js";

const VALIDADE = 60_000;
const memoria = new WeakMap<object, { ate: number; etiquetas: Set<number> }>();

/**
 * Etiquetas de quem pediu para sair. São calculadas aqui, e não na carga do mês, para o pedido valer na hora.
 * Outras instâncias do Worker percebem em até um minuto.
 */
export async function retirados(env: Env, db: BancoMedido): Promise<ReadonlySet<number>> {
  const guardado = memoria.get(env.DB);
  if (guardado && guardado.ate > Date.now()) return guardado.etiquetas;
  const { results } = await db.prepare("SELECT cnpj FROM optout").all<{ cnpj: string }>();
  let etiquetas = new Set<number>();
  if (results.length) {
    const { etiqueta } = await chaveDosDados(env);
    etiquetas = new Set(results.map((r) => etiqueta(r.cnpj)));
  }
  memoria.set(env.DB, { ate: Date.now() + VALIDADE, etiquetas });
  return etiquetas;
}

export async function retirar(env: Env, db: BancoMedido, bruto: unknown, canal: "portal" | "admin"): Promise<void> {
  const cnpj = cleanCnpj(String(bruto ?? ""));
  if (!validateCnpj(cnpj)) throw new ErroDeUso(400, "Confira o CNPJ: ele não é válido.");
  await db.batch([
    db
      .prepare("INSERT INTO optout (cnpj, escopo, pedido_em, canal) VALUES (?, 'tudo', ?, ?) ON CONFLICT (cnpj) DO NOTHING")
      .bind(cnpj, agora(), canal),
    ...apagarEmpresa(db, cnpj),
  ]);
  memoria.delete(env.DB);
}
