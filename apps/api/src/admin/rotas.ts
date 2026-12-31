import { gerarCsv, type Celula } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Contexto, type Ctx } from "../ambiente.js";
import { carregarContagens } from "../base.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { snapshotCotas } from "../quotas/counters.js";
import { neuronsSimulados } from "../rotas/consultor.js";
import { entrar, exigirAdmin, sair } from "./auth.js";
import { montarPainel, tabelaDoPainel } from "./painel.js";

export function criarAdmin(usage: AccountUsageClient) {
  const painel = async (c: Contexto) => {
    const contagens = await carregarContagens(c.env);
    const dias = Number(c.req.query("dias"));
    const setor = c.req.query("setor") || null;
    if (setor && !contagens.divisoes[setor]) throw new ErroDeUso(400, "Setor não encontrado.");
    const conta = await usage.getAccountAiUsage({
      accountId: c.env.CF_ACCOUNT_ID,
      apiToken: c.env.CF_API_TOKEN,
      mockNeurons: neuronsSimulados(c.env),
    });
    return montarPainel(c.get("db"), contagens, conta, {
      dias: [7, 30, 90].includes(dias) ? dias : 30,
      setor,
      uf: c.req.query("uf") || null,
    });
  };

  return new Hono<Ctx>()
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
    .get("/api/admin/painel", async (c) => c.json(await painel(c)))
    .get("/api/admin/cotas", async (c) => c.json(await snapshotCotas(c.get("db"))))
    .get("/api/admin/exportar", async (c) => {
      const nome = c.req.query("tabela") ?? "";
      const linhas = tabelaDoPainel(await painel(c), nome);
      if (!linhas) throw new ErroDeUso(400, "Tabela não encontrada.");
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
