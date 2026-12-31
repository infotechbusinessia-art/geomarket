import { descompactar, SUBTIPO_MINIMO_FILTRO } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { retirados } from "../compra/optout.js";
import { atual, conferirLinhas } from "../dados/pacote.js";
import { chaveDosDados, lerRegistros } from "../dados/registros.js";
import { hojeUtc } from "../quotas/counters.js";
import { subtipoPublico } from "../subtipos.js";
import { agora } from "../visitante.js";

const MAXIMO = 5;

/** "RESTAURANTE SABOR DA CASA" → "RE••••• SA••• DA". Nunca aplicado a pessoa natural, que sai sem nome. */
export function mascarar(nome: string): string {
  return nome
    .split(/\s+/)
    .slice(0, 3)
    .map((p) => (p.length <= 3 ? p : p.slice(0, 2) + "•".repeat(Math.min(5, p.length - 2))))
    .join(" ");
}

/** Tipo de negócio, com a mesma confiança mínima do filtro. */
function tipoDe(extra: string): string | null {
  const s = extra ? (JSON.parse(extra) as { subtipo?: { id: number; c: number } }).subtipo : undefined;
  return s && s.c >= SUBTIPO_MINIMO_FILTRO ? (subtipoPublico(s.id)?.nome ?? null) : null;
}

const rotulo = (texto: string | undefined) =>
  (texto ?? "").replace(/[^\p{L}\p{N} ·,.()/-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 90);

/** Até cinco nomes com parte escondida, para o cliente conferir se a busca é a que ele quer. Também registra a busca. */
export const previa = new Hono<Ctx>().get("/api/previa", async (c) => {
  const db = c.get("db");
  const q = c.req.query();
  const uf = q.uf ?? "";
  const linhas = descompactar(q.l ?? "").slice(0, MAXIMO);
  await conferirLinhas(c.env, uf, linhas);

  const fora = await retirados(c.env, db);
  const { versao } = await atual(c.env);
  const [registros, { etiqueta }] = await Promise.all([
    lerRegistros(c.env, versao, uf, linhas),
    chaveDosDados(c.env),
  ]);

  const nome = rotulo(q.q);
  if (nome) {
    const total = Math.min(5_000_000, Math.max(0, Math.floor(Number(q.total)) || 0));
    await db
      .prepare(
        "INSERT INTO busca_evento (id, dia, query_norm, uf, cnae2, resultados, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), hojeUtc(), nome, uf, /^\d{2}$/.test(q.dv ?? "") ? q.dv : null, total, agora())
      .all();
  }
  return c.json({
    empresas: registros
      .filter((r) => !fora.has(etiqueta(r.cnpj)))
      .map((r) => ({
        linha: r.linha,
        nome: r.pn ? "Empresário individual" : mascarar(r.fantasia || r.razao),
        cnpj: `${r.cnpj.slice(0, 2)}.•••.•••/${r.cnpj.slice(8, 12)}-••`,
        tipo: tipoDe(r.extra),
        rua: r.pn || !r.logradouro ? null : mascarar(r.logradouro),
      })),
  });
});

export function exigirVersao(versao: unknown, noAr: string): void {
  if (versao === noAr) return;
  throw new ErroDeUso(409, "A base foi atualizada. Refaça a busca para usar os dados novos.", { versao: noAr });
}
