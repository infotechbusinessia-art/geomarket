import { cleanCnpj, gerarCsv, type Celula } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Contexto, type Ctx } from "../ambiente.js";
import { retirar } from "../compra/optout.js";
import { temEmail } from "../conta/email.js";
import { chaveValida, gravarControle, lerControles } from "../controle.js";
import { brasil } from "../dados/pacote.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { credenciaisAnalytics } from "../quotas/accountUsage.js";
import {
  COTAS_DEFAULT,
  gravarCotasConfig,
  lerCotasConfig,
  limparCacheCotas,
  validarCotasConfig,
  type CotasConfig,
} from "../quotas/config.js";
import { neuronsSimulados } from "../rotas/consultor.js";
import { agora } from "../visitante.js";
import { registrarAuditoria } from "./auditoria.js";
import { entrar, exigirAdmin, pedirCodigo, sair } from "./auth.js";
import { empresas } from "./empresas.js";
import { montarRobosPainel } from "./robos_painel.js";
import { montarPainel, resumoDoDia, tabelaDoPainel, type Painel } from "./painel.js";

export async function painelDe(c: Contexto, usage: AccountUsageClient): Promise<Painel> {
  const dias = Number(c.req.query("dias"));
  const setor = c.req.query("setor") || null;
  const uf = c.req.query("uf") || null;
  if (setor && !/^\d{2}$/.test(setor)) throw new ErroDeUso(400, "Setor não encontrado.");
  if (uf && !(await brasil(c.env)).ufs[uf]) throw new ErroDeUso(400, "Estado não encontrado.");
  const cred = credenciaisAnalytics(c.env);
  const conta = await usage.getAccountAiUsage({
    accountId: cred.accountId,
    apiToken: cred.apiToken,
    mockNeurons: neuronsSimulados(c.env),
  });
  return montarPainel(c.env, c.get("db"), conta, usage, { dias: [7, 30, 90].includes(dias) ? dias : 30, setor, uf });
}

/** Quem pediu para sair não pode ficar identificado no próprio registro do pedido. */
const cnpjMascarado = (bruto: unknown) => {
  const x = cleanCnpj(String(bruto ?? ""));
  return `${x.slice(0, 2)}.•••.•••/${x.slice(8, 12)}-••`;
};

const recorte = (c: Contexto) => ({ dias: c.req.query("dias"), setor: c.req.query("setor"), uf: c.req.query("uf") });

export function criarAdmin(usage: AccountUsageClient) {
  return new Hono<Ctx>()
    .get("/api/admin/acesso", (c) => c.json({ email: temEmail(c.env) }))
    .post("/api/admin/codigo", async (c) => {
      const { email } = await c.req.json<{ email?: unknown }>();
      await pedirCodigo(c, email);
      return c.json({ ok: true });
    })
    .post("/api/admin/entrar", async (c) => {
      const { email, codigo } = await c.req.json<{ email?: unknown; codigo?: unknown }>();
      return c.json({ email: await entrar(c, String(email ?? ""), String(codigo ?? "")) });
    })
    .post("/api/admin/sair", async (c) => {
      await sair(c);
      return c.json({ ok: true });
    })
    .use("/api/admin/*", async (c, next) => {
      await exigirAdmin(c);
      await next();
    })
    .route("/", empresas)
    .get("/api/admin/painel", async (c) => {
      const painel = await painelDe(c, usage);
      await registrarAuditoria(c.get("db"), await exigirAdmin(c), "painel.ver", null, recorte(c));
      return c.json(painel);
    })
    // Evolução e robôs: só leitura, só agregados, com cache de 60 s. Não grava auditoria (atualiza sozinho a cada minuto).
    .get("/api/admin/robos-painel", async (c) => c.json(await montarRobosPainel(c.env, c.get("db"))))
    .get("/api/admin/resumo", async (c) => {
      const texto = resumoDoDia(await painelDe(c, usage));
      await registrarAuditoria(c.get("db"), await exigirAdmin(c), "resumo.ver", null, recorte(c));
      return c.json({ texto });
    })
    // Só percentuais de uso, sem dado de empresa. A leitura não é registrada; a mudança, logo abaixo, é.
    .get("/api/admin/cotas", async (c) => {
      const cfg = await lerCotasConfig(c.env.KV, { force: true });
      return c.json({
        ...cfg,
        defaults: COTAS_DEFAULT,
        max_proprio_pct: 80,
        nota: "Temporário: default 60% até a InvestX publicar o próprio limite de 20%. Teto permanente do Geo Market: 80%.",
      });
    })
    .put("/api/admin/cotas", async (c) => {
      if (!c.env.KV) throw new ErroDeUso(503, "KV geomarket-kv não configurado neste Worker.");
      const body = await c.req.json<Partial<CotasConfig>>();
      const antes = await lerCotasConfig(c.env.KV, { force: true });
      const candidato = validarCotasConfig({
        workers_ai_pct: body.workers_ai_pct ?? antes.workers_ai_pct,
        servicos_pct: body.servicos_pct ?? antes.servicos_pct,
        corte_conta_pct: body.corte_conta_pct ?? antes.corte_conta_pct,
      });
      const por = await exigirAdmin(c);
      const depois = await gravarCotasConfig(c.env.KV, candidato);
      limparCacheCotas();
      await registrarAuditoria(
        c.get("db"),
        por,
        "cotas",
        {
          workers_ai_pct: antes.workers_ai_pct,
          servicos_pct: antes.servicos_pct,
          corte_conta_pct: antes.corte_conta_pct,
        },
        {
          workers_ai_pct: depois.workers_ai_pct,
          servicos_pct: depois.servicos_pct,
          corte_conta_pct: depois.corte_conta_pct,
        },
      );
      return c.json({
        ...depois,
        defaults: COTAS_DEFAULT,
        max_proprio_pct: 80,
      });
    })
    /** Botões: nenhum apaga dado. Pausar vale no próximo lote do robô; reprocessar é atendido na próxima execução. */
    .post("/api/admin/controle", async (c) => {
      const { chave, valor } = await c.req.json<{ chave?: unknown; valor?: unknown }>();
      const nome = String(chave ?? "");
      if (!chaveValida(nome, Object.keys((await brasil(c.env)).ufs))) throw new ErroDeUso(400, "Controle desconhecido.");
      const novo = nome.startsWith("reprocessar:") ? String(agora()) : valor === true ? "1" : "0";
      const db = c.get("db");
      const por = await exigirAdmin(c);
      const antes = (await lerControles(db))[nome] ?? null;
      await gravarControle(db, nome, novo, por);
      await registrarAuditoria(db, por, "controle", { chave: nome, valor: antes }, { chave: nome, valor: novo });
      return c.json({ chave: nome, valor: novo });
    })
    .post("/api/admin/optout", async (c) => {
      const { cnpj } = await c.req.json<{ cnpj?: unknown }>();
      await retirar(c.env, c.get("db"), cnpj, "admin");
      await registrarAuditoria(c.get("db"), await exigirAdmin(c), "optout", null, { cnpj: cnpjMascarado(cnpj) });
      return c.json({ ok: true });
    })
    .get("/api/admin/exportar", async (c) => {
      const nome = c.req.query("tabela") ?? "";
      const linhas = tabelaDoPainel(await painelDe(c, usage), nome);
      if (!linhas) throw new ErroDeUso(400, "Tabela não encontrada.");
      await registrarAuditoria(c.get("db"), await exigirAdmin(c), "painel.exportar", null, { tabela: nome, ...recorte(c) });
      const colunas = Object.keys(linhas[0] ?? {});
      const csv = gerarCsv(
        colunas,
        linhas.map((l) => colunas.map((x) => celula(l[x]))),
      );
      return new Response(csv, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="geomarket-admin-${nome}.csv"`,
          "cache-control": "no-store",
        },
      });
    });
}

function celula(valor: unknown): Celula {
  if (typeof valor === "boolean") return valor ? "sim" : "não";
  return typeof valor === "number" ? valor : valor == null ? null : String(valor);
}
