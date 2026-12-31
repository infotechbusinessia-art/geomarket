import type { Categoria } from "@infotech/core";
import { Hono } from "hono";
import { emProducao, ErroDeUso, type Contexto, type Ctx, type Env } from "../ambiente.js";
import { escolherCategoria, NEURONS_RESERVADOS, redigirComIa } from "../consultor.js";
import { iaLigada } from "../controle.js";
import { lerJson } from "../dados/pacote.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { gateWorkersAi, hojeUtc, somarNeurons } from "../quotas/counters.js";
import { classificador } from "../subtipos.js";
import { garantirConta } from "../visitante.js";

const PERGUNTAS_POR_DIA = 5;
const MAX_FATOS = 2500;

/** Neurons da conta inteira: simulados só fora de produção ou quando o teste define. */
export function neuronsSimulados(env: Env): number | null | undefined {
  if (env.MOCK_ACCOUNT_AI_NEURONS === "unavailable") return null;
  if (env.MOCK_ACCOUNT_AI_NEURONS) return Number(env.MOCK_ACCOUNT_AI_NEURONS);
  return emProducao(env) ? undefined : null;
}

type Chamada<T> = (ai: NonNullable<Env["AI"]>) => Promise<{ resultado: T | null; neurons: number }>;

export function criarConsultor(usage: AccountUsageClient) {
  /** Passa por todas as travas antes de chamar a IA. Sem ela, o site segue com a resposta calculada da base. */
  async function usarIa<T>(c: Contexto, chamada: Chamada<T>) {
    const recusar = (motivo: string) => ({ resultado: null, modo: "dados" as const, motivo });
    const { AI } = c.env;
    const db = c.get("db");
    if (!AI || !(await iaLigada(db))) return recusar("ia_indisponivel");
    const cota = await gateWorkersAi({
      db,
      env: c.env,
      usage,
      mockAccountNeurons: neuronsSimulados(c.env),
    });
    if (!cota.allowed) {
      if (cota.corteContaAtivo) {
        throw new ErroDeUso(503, cota.message ?? "Conta Cloudflare no limite diário. Tente amanhã (UTC).", {
          motivo: "corte_conta",
        });
      }
      return recusar(cota.reason);
    }

    let conta: string;
    try {
      conta = await garantirConta(c, db);
    } catch (erro) {
      if (erro instanceof ErroDeUso && erro.status === 401) return recusar("entrar");
      throw erro;
    }
    const dia = hojeUtc();
    const uso = await db
      .prepare(
        `INSERT INTO ia_uso (usuario_id, dia, perguntas) VALUES (?1, ?2, 1)
         ON CONFLICT (usuario_id, dia) DO UPDATE SET perguntas = perguntas + 1 WHERE perguntas < ?3
         RETURNING perguntas`,
      )
      .bind(conta, dia, PERGUNTAS_POR_DIA)
      .first<{ perguntas: number }>();
    if (!uso) return recusar("limite_diario");

    // Reservar antes de chamar impede que perguntas simultâneas passem do teto juntas.
    if ((await somarNeurons(db, NEURONS_RESERVADOS, dia)) > cota.geomarketCap) {
      await somarNeurons(db, -NEURONS_RESERVADOS, dia);
      return recusar("geomarket_cap");
    }
    const { resultado, neurons } = await chamada(AI);
    if (neurons !== NEURONS_RESERVADOS) await somarNeurons(db, neurons - NEURONS_RESERVADOS, dia);
    if (resultado === null) return recusar("ia_indisponivel");
    return { resultado, modo: "ia" as const, usadas: uso.perguntas, limite: PERGUNTAS_POR_DIA };
  }

  return new Hono<Ctx>()
    /** `fatos` é a resposta que o navegador já calculou da base. A IA só reescreve e não pode citar outro número. */
    .post("/v1/ia/mensagens", async (c) => {
      const { mensagem, fatos } = await c.req.json<{ mensagem?: unknown; fatos?: unknown }>();
      const pergunta = String(mensagem ?? "").trim().slice(0, 300);
      const base = String(fatos ?? "").trim().slice(0, MAX_FATOS);
      if (pergunta.length < 2 || !base) throw new ErroDeUso(400, "Escreva sua pergunta.");
      const { resultado, ...resto } = await usarIa(c, (ai) => redigirComIa(ai, pergunta, base));
      return c.json({ resposta: resultado, ...resto });
    })

    .post("/v1/ia/categoria", async (c) => {
      const { texto } = await c.req.json<{ texto?: unknown }>();
      const produto = String(texto ?? "").trim().slice(0, 120);
      if (produto.length < 2) throw new ErroDeUso(400, "Escreva o que você vende.");
      const categorias = await lerJson<Categoria[]>(c.env, "categorias");
      // O tipo de cliente citado ("para pizzarias") sai do dicionário, sem gastar IA.
      const subtipos = classificador.citados(produto).slice(0, 5).map((s) => ({ id: s.id, chave: s.chave, nome: s.nome }));
      const { resultado, ...resto } = await usarIa(c, (ai) => escolherCategoria(ai, produto, categorias));
      return c.json({ categoria: resultado, subtipos, ...resto });
    });
}
