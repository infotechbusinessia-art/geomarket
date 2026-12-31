import type { BancoMedido } from "./db/medido.js";
import { agora } from "./visitante.js";

export const FONTES = ["osm", "sites", "google_maps", "reclame_aqui", "instagram", "consumidor_gov"] as const;

/** O que o admin pode ligar, desligar ou pedir. Qualquer outra chave é recusada. */
export function chaveValida(chave: string, ufs: readonly string[]): boolean {
  const [tipo, nome] = chave.split(":");
  if (chave === "ia") return true;
  if (tipo === "fonte") return (FONTES as readonly string[]).includes(nome ?? "");
  return tipo === "reprocessar" && ufs.includes(nome ?? "");
}

export async function lerControles(db: BancoMedido): Promise<Record<string, string>> {
  const { results } = await db.prepare("SELECT chave, valor FROM controle").all<{ chave: string; valor: string }>();
  return Object.fromEntries(results.map((r) => [r.chave, r.valor]));
}

export async function iaLigada(db: BancoMedido): Promise<boolean> {
  const r = await db.prepare("SELECT valor FROM controle WHERE chave = 'ia'").first<{ valor: string }>();
  return r?.valor !== "0";
}

export async function gravarControle(db: BancoMedido, chave: string, valor: string, por: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO controle (chave, valor, por, em) VALUES (?, ?, ?, ?)
       ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor, por = excluded.por, em = excluded.em`,
    )
    .bind(chave, valor, por, agora())
    .all();
}
