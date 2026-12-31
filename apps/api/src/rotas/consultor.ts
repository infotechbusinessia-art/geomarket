import { Hono } from "hono";
import { emProducao, ErroDeUso, type Ctx, type Env } from "../ambiente.js";
import { carregarContagens } from "../base.js";
import { NEURONS_RESERVADOS, redigirComIa, responderComDados } from "../consultor.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { gateWorkersAi, hojeUtc, somarNeurons } from "../quotas/counters.js";
import { garantirConta } from "../visitante.js";

const PERGUNTAS_POR_DIA = 5;

/** Neurons da conta inteira: simulados só fora de produção ou quando o teste define. */
export function neuronsSimulados(env: Env): number | null | undefined {
  if (env.MOCK_ACCOUNT_AI_NEURONS === "unavailable") return null;
  if (env.MOCK_ACCOUNT_AI_NEURONS) return Number(env.MOCK_ACCOUNT_AI_NEURONS);
  return emProducao(env) ? undefined : null;
}

export function criarConsultor(usage: AccountUsageClient) {
  return new Hono<Ctx>().post("/v1/ia/mensagens", async (c) => {
    const { mensagem } = await c.req.json<{ mensagem?: unknown }>();
    const pergunta = String(mensagem ?? "").trim().slice(0, 300);
    if (pergunta.length < 2) throw new ErroDeUso(400, "Escreva sua pergunta.");

    const { texto: fatos, acoes } = responderComDados(await carregarContagens(c.env), pergunta);
    const comDados = (motivo: string) => c.json({ resposta: fatos, acoes, modo: "dados", motivo });

    const { AI } = c.env;
    if (!AI) return comDados("ia_indisponivel");

    const db = c.get("db");
    const cota = await gateWorkersAi({
      db,
      usage,
      accountId: c.env.CF_ACCOUNT_ID,
      apiToken: c.env.CF_API_TOKEN,
      mockAccountNeurons: neuronsSimulados(c.env),
      geomarketFrac: c.env.GEOMARKET_AI_FRAC ? Number(c.env.GEOMARKET_AI_FRAC) : undefined,
    });
    if (!cota.allowed) return comDados(cota.reason);

    const conta = await garantirConta(c, db);
    const dia = hojeUtc();
    const uso = await db
      .prepare(
        `INSERT INTO ia_uso (usuario_id, dia, perguntas) VALUES (?1, ?2, 1)
         ON CONFLICT (usuario_id, dia) DO UPDATE SET perguntas = perguntas + 1 WHERE perguntas < ?3
         RETURNING perguntas`,
      )
      .bind(conta, dia, PERGUNTAS_POR_DIA)
      .first<{ perguntas: number }>();
    if (!uso) return comDados("limite_diario");

    // Reservar antes de chamar impede que perguntas simultâneas passem do teto juntas.
    if ((await somarNeurons(db, NEURONS_RESERVADOS, dia)) > cota.geomarketCap) {
      await somarNeurons(db, -NEURONS_RESERVADOS, dia);
      return comDados("geomarket_cap");
    }
    const { texto, neurons } = await redigirComIa(AI, pergunta, fatos);
    if (neurons !== NEURONS_RESERVADOS) {
      await somarNeurons(db, neurons - NEURONS_RESERVADOS, dia);
    }
    if (!texto) return comDados("ia_indisponivel");
    return c.json({
      resposta: texto,
      acoes,
      modo: "ia",
      usadas: uso.perguntas,
      limite: PERGUNTAS_POR_DIA,
    });
  });
}
