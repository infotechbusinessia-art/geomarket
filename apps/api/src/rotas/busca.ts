import { nomeDoSetor } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { carregarContagens } from "../base.js";
import { hojeUtc } from "../quotas/counters.js";
import { agora, contaExistente } from "../visitante.js";

const LIMITE_MAXIMO = 200;

type LinhaVitrine = {
  id: number;
  cnpj: string;
  nome: string;
  cidade: string;
  municipio: number;
  bairro: string | null;
  cnae: string;
  atividade: string;
  porte: string | null;
  abertura: string | null;
  ei: number;
  telefone: number;
  email: number;
  total: number;
};

export const busca = new Hono<Ctx>().get("/api/busca", async (c) => {
  const db = c.get("db");
  const q = c.req.query();
  const base = await carregarContagens(c.env);

  const cidade = q.cidade || null;
  const setor = q.setor || null;
  if (!cidade && !setor) throw new ErroDeUso(400, "Escolha uma cidade ou um setor.");
  if (cidade && !base.cidades[cidade]) {
    throw new ErroDeUso(400, "Esta cidade não tem empresas na base de teste.");
  }
  if (setor && !nomeDoSetor(base, setor)) throw new ErroDeUso(400, "Setor não encontrado.");

  const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number(q.limite) || 30));
  const pagina = Math.max(1, Math.floor(Number(q.pagina)) || 1);

  const onde = ["oculto = 0"];
  const params: unknown[] = [];
  const filtrar = (sql: string, valor?: unknown) => {
    onde.push(sql);
    if (valor !== undefined) params.push(valor);
  };
  if (setor) {
    filtrar("divisao = ?", setor.slice(0, 2));
    if (setor.length > 2) filtrar("cnae = ?", setor);
  }
  if (cidade) filtrar("municipio = ?", Number(cidade));
  if (q.bairro) filtrar("bairro = ?", q.bairro);
  if (q.ei !== "1") filtrar("pessoa_natural = 0");
  if (q.contato === "telefone") filtrar("tem_telefone = 1");
  if (q.contato === "email") filtrar("tem_email = 1");
  if (q.contato === "algum") filtrar("(tem_telefone = 1 OR tem_email = 1)");

  const { results } = await db
    .prepare(
      `SELECT lead_id AS id, cnpj_mascara AS cnpj, nome_mascara AS nome, cidade, municipio, bairro,
              cnae, atividade, porte, abertura, pessoa_natural AS ei, tem_telefone AS telefone,
              tem_email AS email, COUNT(*) OVER () AS total
         FROM vitrine_lead
        WHERE ${onde.join(" AND ")}
        ORDER BY tem_telefone + tem_email DESC, lead_id
        LIMIT ? OFFSET ?`,
    )
    .bind(...params, limite, (pagina - 1) * limite)
    .all<LinhaVitrine>();
  const total = results[0]?.total ?? 0;

  const conta = results.length ? await contaExistente(c, db) : null;
  const compradas = new Set<number>();
  if (conta) {
    const { results: minhas } = await db
      .prepare(
        `SELECT e.lead_id AS id FROM entrega_lead e
           JOIN compra_item i ON i.conta_id = ? AND i.cnpj = e.cnpj
          WHERE e.lead_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(conta, JSON.stringify(results.map((r) => r.id)))
      .all<{ id: number }>();
    minhas.forEach((m) => compradas.add(m.id));
  }

  if (pagina === 1 && limite < LIMITE_MAXIMO) {
    const rotulo = [
      setor ? nomeDoSetor(base, setor) : "Todos os setores",
      cidade ? base.cidades[cidade]![0] : "todas as cidades",
    ].join(" · ");
    await db
      .prepare(
        "INSERT INTO busca_evento (id, dia, query_norm, uf, cnae2, resultados, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        hojeUtc(),
        rotulo,
        base.uf,
        setor?.slice(0, 2) ?? null,
        total,
        agora(),
      )
      .all();
  }

  return c.json({
    versao: base.versao,
    total,
    pagina,
    empresas: results.map(({ total: _, ei, telefone, email, ...r }) => ({
      ...r,
      ei: Boolean(ei),
      telefone: Boolean(telefone),
      email: Boolean(email),
      comprada: compradas.has(r.id),
    })),
  });
});
