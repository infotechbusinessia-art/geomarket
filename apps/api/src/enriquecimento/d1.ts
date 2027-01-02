import type { BancoMedido } from "../db/medido.js";

/**
 * Enriquecimento que os robôs mandaram ao D1, por linha da UF. O pacote publicado (bits de site/cardápio/nota e
 * os registros cifrados) só recebe isso quando a base é montada de novo, na carga mensal. Até lá, a prévia, a
 * cotação e a entrega leem daqui.
 */
export type EnriquecidoD1 = {
  linha: number;
  site: string | null;
  cardapio_url: string | null;
  cardapio_itens: number;
  nota: number | null;
  avaliacoes: number | null;
};

const LOTE = 80; // limite de parâmetros por consulta no D1

export async function enriquecidosPorLinha(
  db: BancoMedido,
  versao: string,
  uf: string,
  linhas: readonly number[],
): Promise<Map<number, EnriquecidoD1>> {
  const mapa = new Map<number, EnriquecidoD1>();
  const unicas = [...new Set(linhas)];
  for (let i = 0; i < unicas.length; i += LOTE) {
    const parte = unicas.slice(i, i + LOTE);
    try {
      const { results } = await db
        .prepare(
          "SELECT linha, site, cardapio_url, cardapio_itens, nota, avaliacoes FROM enriquecimento" +
            " WHERE versao = ? AND uf = ? AND linha IN (" + parte.map(() => "?").join(",") + ")",
        )
        .bind(versao, uf, ...parte)
        .all<EnriquecidoD1>();
      for (const r of results) mapa.set(r.linha, r);
    } catch {
      // Tabela ainda não migrada em algum ambiente local: segue só com o pacote.
    }
  }
  return mapa;
}

export const temSiteD1 = (e: EnriquecidoD1 | undefined) => typeof e?.site === "string" && /^https?:\/\//i.test(e.site);
export const temCardapioD1 = (e: EnriquecidoD1 | undefined) =>
  Boolean(e && ((typeof e.cardapio_url === "string" && e.cardapio_url !== "") || e.cardapio_itens > 0));
export const temNotaD1 = (e: EnriquecidoD1 | undefined) => Boolean(e && e.nota !== null && e.nota >= 1 && e.nota <= 5);
