import { Hono } from "hono";
import { criarAdmin } from "./admin/rotas.js";
import { cookieDeAdmin } from "./admin/auth.js";
import { ErroDeUso, type Ctx } from "./ambiente.js";
import { atual } from "./dados/pacote.js";
import { BancoMedido } from "./db/medido.js";
import { LimitePorMinuto } from "./limite.js";
import { createAccountUsageClient } from "./quotas/accountUsage.js";
import { cfgComFailSafe, corteEfetivoPct, fracaoServicos } from "./quotas/config.js";
import { estadoCorteConta, lerUso, registrarRequisicao, travaDeServico } from "./quotas/counters.js";
import { acompanhamento } from "./rotas/acompanhamento.js";
import { carteira } from "./rotas/carteira.js";
import { compras } from "./rotas/compras.js";
import { conta } from "./rotas/conta.js";
import { criarConsultor } from "./rotas/consultor.js";
import { listas } from "./rotas/listas.js";
import { previa, sinaisRobos } from "./rotas/previa.js";
import { criarRobos } from "./rotas/robos.js";

const TETO_POR_MINUTO = 60;
/** Rotas caras ou sensíveis têm um teto próprio, menor. `:cnpj` conta todas as empresas juntas. */
const TETOS: Record<string, number> = {
  "/api/admin/entrar": 5,
  "/api/admin/codigo": 3,
  "/api/admin/cotas": 10,
  "/api/admin/empresas": 30,
  "/api/admin/empresas/resumo": 10,
  "/api/admin/empresas/exportar": 3,
  "/api/admin/empresas/:cnpj": 30,
  "/api/admin/empresas/:cnpj/subtipo": 20,
  "/api/admin/empresas/:cnpj/reprocessar": 10,
  "/api/admin/subtipo/testar": 30,
  "/api/admin/execucoes": 10,
  "/api/admin/auditoria": 10,
  "/api/admin/robos-painel": 10,
  "/api/robos/controle": 30,
  "/api/robos/atendido": 30,
  "/api/robos/progresso": 60,
  "/api/robos/optout": 15,
  "/api/robos/enriquecimento": 30,
  "/api/robos/geo": 30,
  "/api/robos/execucao": 30,
  "/api/robos/pendencias": 15,
  "/api/robos/resumo": 5,
  "/api/robos/:acao": 30,
  "/api/previa": 30,
  "/api/enriquecimento/sinais": 30,
  "/v1/entrar": 8,
  "/v1/entrar/codigo": 4,
  "/v1/entrar/codigo-pessoal": 5,
  "/v1/conta/codigo-pessoal": 5,
  "/v1/optout": 5,
  "/v1/dedupe": 10,
  "/v1/ia/mensagens": 10,
  "/v1/ia/categoria": 10,
  "/v1/compras": 10,
  "/v1/compras/empresa": 30,
  "/v1/acompanhamento": 30,
};
const PADROES = Object.keys(TETOS)
  .filter((k) => k.includes(":"))
  .map((k) => [new RegExp(`^${k.replace(/:\w+/g, "[^/]+")}$`), k] as const);
/** A rota com teto a que o endereço pertence. O endereço exato vale antes do padrão. */
const rotaComTeto = (path: string) => (Object.hasOwn(TETOS, path) ? path : PADROES.find(([r]) => r.test(path))?.[1]);
const CORPO_MAXIMO = 200_000;

export function criarApp({
  usage = createAccountUsageClient(),
  limite = new LimitePorMinuto(),
} = {}) {
  const app = new Hono<Ctx>();

  app.onError((erro, c) => {
    if (erro instanceof ErroDeUso) return c.json({ error: erro.message, ...erro.detalhes }, erro.status);
    if (erro instanceof SyntaxError) return c.json({ error: "Requisição inválida." }, 400);
    console.error("erro inesperado em", c.req.path, erro);
    return c.json({ error: "Algo deu errado do nosso lado. Tente de novo em instantes." }, 500);
  });

  app.get("/health", async (c) => {
    const versao = await atual(c.env).then((a) => a.versao, () => null);
    return c.json({ ok: versao !== null, service: "geomarket-api", version: versao, prefix: "geomarket-" });
  });

  // Contatos: só saem por /v1/compras. O conteúdo já é cifrado; o endereço direto também fica fechado.
  app.all("/privado/*", (c) => c.json({ error: "Endereço não encontrado." }, 404));

  app.use("*", async (c, next) => {
    const { path, method } = c.req;
    if (!path.startsWith("/v1/") && !path.startsWith("/api/")) return next();

    const ip = c.req.header("cf-connecting-ip") ?? "local";
    const geral = Number(c.env.PUBLIC_RATE_LIMIT_PER_MIN) || TETO_POR_MINUTO;
    const rota = rotaComTeto(path);
    // No admin conta também por sessão: trocar de rede não dá um limite novo.
    const sessao = path.startsWith("/api/admin/") ? cookieDeAdmin(c) : "";
    if (
      limite.excedeu(ip, geral) ||
      (rota && limite.excedeu(`${rota} ${ip}`, TETOS[rota]!)) ||
      (rota && sessao && limite.excedeu(`${rota} sessao ${sessao}`, TETOS[rota]!))
    ) {
      c.header("retry-after", "60");
      throw new ErroDeUso(429, "Muitos pedidos em pouco tempo. Espere um minuto e tente de novo.");
    }
    if (method !== "GET") {
      const origem = c.req.header("sec-fetch-site");
      if (origem && origem !== "same-origin" && origem !== "none") {
        return c.json({ error: "Pedido vindo de outro site." }, 403);
      }
      if (Number(c.req.header("content-length")) > CORPO_MAXIMO) {
        throw new ErroDeUso(413, "Arquivo grande demais.");
      }
    }

    const db = new BancoMedido(c.env.DB);
    c.set("db", db);

    // Corte pelo total da conta (Analytics): pausa IA e escritas não essenciais com 503.
    const corte = await estadoCorteConta(c.env, usage);
    const pathConsome =
      path.startsWith("/v1/ia/") ||
      path === "/api/robos/enriquecimento" ||
      path === "/api/robos/geo" ||
      (method !== "GET" &&
        (path.startsWith("/v1/compras") || path.startsWith("/v1/listas") || path === "/v1/dedupe" || path === "/v1/acompanhamento"));
    if (corte.ativo && pathConsome) {
      throw new ErroDeUso(
        503,
        "A conta Cloudflare compartilhada está perto do limite grátis do dia. O Geo Market pausou consultor e escritas até amanhã (UTC). Mapa e contagens seguem no ar.",
        { motivo: "corte_conta", corte_pct: corteEfetivoPct(corte.cfg) },
      );
    }

    const cfg = cfgComFailSafe(corte.cfg, corte.disponivel);
    const usoApp = await lerUso(db);
    const trava = travaDeServico(
      {
        ...usoApp,
        d1_lidas: Math.max(usoApp.d1_lidas, corte.proprio?.d1_reads ?? 0),
        d1_gravadas: Math.max(usoApp.d1_gravadas, corte.proprio?.d1_writes ?? 0),
      },
      fracaoServicos(cfg),
    );
    if (trava) {
      // Mapa, contagens e páginas de cidade são estáticos e continuam no ar.
      throw new ErroDeUso(
        429,
        "O limite gratuito de hoje foi atingido. Busca e compras voltam às 21h (horário de Brasília); mapa e contagens continuam funcionando.",
        { recurso: trava.recurso, usado: trava.usado, teto: trava.teto },
      );
    }
    c.header("cache-control", "private, no-store");
    // Respostas dependem dos cookies (admin, conta): nenhum cache compartilhado pode guardá-las.
    c.header("vary", "Cookie");
    try {
      await next();
    } finally {
      const registro = registrarRequisicao(db).catch((e) => console.error("contador de uso", e));
      try {
        c.executionCtx.waitUntil(registro);
      } catch {
        await registro;
      }
    }
  });

  app.route("/", conta);
  app.route("/", previa);
  app.route("/", sinaisRobos);
  app.route("/", carteira);
  app.route("/", compras);
  app.route("/", listas);
  app.route("/", criarConsultor(usage));
  app.route("/", acompanhamento);
  app.route("/", criarAdmin(usage));
  app.route("/", criarRobos(usage));

  app.all("*", async (c) => {
    if (c.req.path.startsWith("/v1/") || c.req.path.startsWith("/api/")) {
      return c.json({ error: "Endereço não encontrado." }, 404);
    }
    // Páginas antigas por município que não existem mais.
    if (c.req.path.startsWith("/seo/")) return c.redirect("/cidades", 301);
    const pagina = await c.env.ASSETS.fetch(new URL("/404", c.req.url).href);
    return new Response(pagina.body, {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });

  /**
   * Apelidos em /api para as rotas de /v1 que precisam saber se quem pede é o admin (compras, orçamento, carteira).
   * O cookie gm_admin tem caminho /api e o navegador não o manda para /v1; por isso o site chama /api/v1/...,
   * e aqui o pedido segue para a mesma rota /v1, com os mesmos limites e travas.
   */
  const buscar = app.fetch.bind(app);
  const APELIDOS = new Set(["/api/v1/carteira", "/api/v1/compras", "/api/v1/compras/orcamento"]);
  app.fetch = ((pedido: Request, ...resto: unknown[]) => {
    const url = new URL(pedido.url);
    if (APELIDOS.has(url.pathname)) {
      url.pathname = url.pathname.slice("/api".length);
      pedido = new Request(url, pedido);
    }
    return (buscar as (...a: unknown[]) => unknown)(pedido, ...resto);
  }) as typeof app.fetch;

  return app;
}

export default criarApp();
