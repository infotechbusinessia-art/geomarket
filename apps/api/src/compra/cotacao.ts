import { deBase64, descompactar, LEVEL_CREDITS, MAX_EMPRESAS_POR_COMPRA, type Nivel } from "@infotech/core";
import { ErroDeUso, type Env } from "../ambiente.js";
import { atual, conferirLinhas, etiquetasDe, sinaisDe } from "../dados/pacote.js";
import { enriquecidosPorLinha, temCardapioD1, temNotaD1, temSiteD1 } from "../enriquecimento/d1.js";
import type { BancoMedido } from "../db/medido.js";
import { retirados } from "./optout.js";

export const NIVEIS: readonly Nivel[] = ["essencial", "completo", "vertical"];
const PRECO = NIVEIS.map((n) => LEVEL_CREDITS[n]);
const MAX_LOTES = 60;

export type ItemPedido = { uf: string; nivel: Nivel; linhas: string };
export type LinhaCotada = { uf: string; linha: number; etiqueta: number; nivel: number; custo: number };
export type Cotacao = {
  novas: LinhaCotada[];
  creditos: number;
  jaCompradas: number;
  /** Empresas que pediram para sair depois da carga do mês. */
  retiradas: number;
};

/** Itens pedidos → linhas por UF com o maior nível pedido para cada uma. */
async function lerItens(env: Env, itens: unknown): Promise<Map<string, Map<number, number>>> {
  if (!Array.isArray(itens) || !itens.length || itens.length > MAX_LOTES) {
    throw new ErroDeUso(400, `Escolha de 1 a ${MAX_LOTES} listas por compra.`);
  }
  const porUf = new Map<string, Map<number, number>>();
  let total = 0;
  for (const item of itens as ItemPedido[]) {
    const nivel = NIVEIS.indexOf(item?.nivel);
    if (nivel < 0 || typeof item.linhas !== "string" || typeof item.uf !== "string") {
      throw new ErroDeUso(400, "Lista de empresas inválida. Refaça a busca.");
    }
    const linhas = descompactar(item.linhas);
    total += linhas.length;
    if (total > 2 * MAX_EMPRESAS_POR_COMPRA) break;
    await conferirLinhas(env, item.uf, linhas);
    const daUf = porUf.get(item.uf) ?? new Map<number, number>();
    for (const l of linhas) daUf.set(l, Math.max(nivel, daUf.get(l) ?? 0));
    porUf.set(item.uf, daUf);
  }
  const unicas = [...porUf.values()].reduce((s, m) => s + m.size, 0);
  if (!unicas) throw new ErroDeUso(400, "O carrinho está vazio.");
  if (unicas > MAX_EMPRESAS_POR_COMPRA) {
    throw new ErroDeUso(
      400,
      `Cada compra leva até ${MAX_EMPRESAS_POR_COMPRA.toLocaleString("pt-BR")} empresas. Divida o carrinho em duas compras.`,
    );
  }
  return porUf;
}

type Pedido = { etiquetas: string; niveis: string };

/** Etiqueta → maior nível já comprado pela conta. */
export async function jaCompradas(db: BancoMedido, conta: string | null): Promise<Map<number, number>> {
  const tem = new Map<number, number>();
  if (!conta) return tem;
  const { results } = await db
    .prepare("SELECT etiquetas, niveis FROM pedido WHERE conta_id = ?")
    .bind(conta)
    .all<Pedido>();
  for (const p of results) {
    const e = deBase64(p.etiquetas);
    const v = new DataView(e.buffer);
    const n = deBase64(p.niveis);
    for (let i = 0; i < n.length; i++) {
      const etiqueta = v.getUint32(i * 4, true);
      tem.set(etiqueta, Math.max(n[i]!, tem.get(etiqueta) ?? 0));
    }
  }
  return tem;
}

/** O que seria cobrado agora. Quem já foi comprado em nível menor paga só a diferença. */
export async function cotar(env: Env, db: BancoMedido, conta: string | null, itens: unknown): Promise<Cotacao> {
  const porUf = await lerItens(env, itens);
  const [minhas, fora] = await Promise.all([jaCompradas(db, conta), retirados(env, db)]);
  const r: Cotacao = { novas: [], creditos: 0, jaCompradas: 0, retiradas: 0 };
  for (const [uf, pedidas] of porUf) {
    const linhas = [...pedidas.keys()].sort((a, b) => a - b);
    const querMais = [...pedidas.values()].some(Boolean);
    const etiquetas = await etiquetasDe(env, uf, linhas);
    const sinais = querMais ? await sinaisDe(env, uf) : null;
    // O que os robôs acharam depois da última montagem da base está no D1, não nos bits do pacote.
    const doRobo = querMais ? await enriquecidosPorLinha(db, (await atual(env)).versao, uf, linhas) : new Map();
    linhas.forEach((linha, i) => {
      const etiqueta = etiquetas[i]!;
      if (fora.has(etiqueta)) return void r.retiradas++;
      let nivel = pedidas.get(linha)!;
      const robo = doRobo.get(linha);
      // Só cobra o nível maior quando os dados dele existem.
      if (nivel === 2 && !sinais!.vertical(linha) && !temCardapioD1(robo) && !temNotaD1(robo)) nivel = 1;
      if (nivel === 1 && !sinais!.completo(linha) && !temSiteD1(robo)) nivel = 0;
      const tenho = minhas.get(etiqueta);
      if (tenho !== undefined && tenho >= nivel) return void r.jaCompradas++;
      const custo = PRECO[nivel]! - (tenho === undefined ? 0 : PRECO[tenho]!);
      r.novas.push({ uf, linha, etiqueta, nivel, custo });
      r.creditos += custo;
    });
  }
  return r;
}
