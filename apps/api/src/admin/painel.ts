import { CREDIT_PACKAGES, FREE_DAILY, type PacoteId } from "@infotech/core";
import type { Env } from "../ambiente.js";
import { FONTES, lerControles } from "../controle.js";
import { atual, lerJson } from "../dados/pacote.js";
import type { BancoMedido } from "../db/medido.js";
import type { AccountAiUsage, AccountUsageClient } from "../quotas/accountUsage.js";
import { snapshotCotas } from "../quotas/counters.js";
import { cfgComFailSafe, corteEfetivoPct } from "../quotas/config.js";
import { agora } from "../visitante.js";
import { temEmail } from "../conta/email.js";

/** `privado/{versao}/admin.json`, gravado pela carga. Só contagens. */
export type DadosDaCarga = {
  versao: string;
  contadores: string[];
  historico: Array<Record<string, number> & { mes: string }>;
  ufs: Record<string, { mei: number; segundos: number; div: Record<string, number[]> }>;
};

/**
 * Os robôs avisam o andamento por frente (A–D e G, a geocodificação), nunca por fonte. O painel "Fontes"
 * procurava linhas `fonte:*` que ninguém grava e mostrava "Nunca rodou" para tudo. Aqui a situação de cada
 * fonte sai das frentes que a usam. Uma linha `fonte:*`, se um dia existir, continua valendo.
 */
const FRENTE_DA_FONTE: Record<string, { frentes: string[]; nome: string; desligada?: string }> = {
  osm: { frentes: ["G"], nome: "Nominatim (OpenStreetMap), robô de geocodificação" },
  sites: { frentes: ["B", "C"], nome: "sites das empresas, frentes B e C" },
  google_maps: { frentes: [], nome: "", desligada: "coleta do Google Maps desligada" },
  reclame_aqui: { frentes: [], nome: "", desligada: "coleta do Reclame Aqui desligada" },
  instagram: { frentes: ["B", "C"], nome: "Instagram achado nos sites das empresas, frentes B e C" },
  consumidor_gov: { frentes: [], nome: "", desligada: "sem robô que leia o consumidor.gov.br" },
};

export function situacaoDaFonte(fonte: string, robos: Robo[]) {
  const propria = robos.find((r) => r.frente === `fonte:${fonte}`);
  if (propria) {
    const { estado, ultimo_sucesso, bloqueios, detalhe } = propria;
    return { estado, ultimo_sucesso, bloqueios, detalhe };
  }
  const mapa = FRENTE_DA_FONTE[fonte];
  const linhas = mapa ? robos.filter((r) => mapa.frentes.includes(r.frente)) : [];
  if (!mapa || !linhas.length) {
    if (mapa?.desligada) return { estado: "desligada", ultimo_sucesso: null, bloqueios: 0, detalhe: mapa.desligada };
    return { estado: "nunca_rodou", ultimo_sucesso: null, bloqueios: 0, detalhe: "" };
  }
  const ultima = linhas.reduce((a, b) => (b.atualizado_em > a.atualizado_em ? b : a));
  const sucessos = linhas.map((r) => r.ultimo_sucesso ?? 0).filter(Boolean);
  const feitas = linhas.filter((r) => r.estado !== "rodando");
  const estado = linhas.some((r) => r.estado === "rodando")
    ? "rodando"
    : feitas.length && feitas.every((r) => r.estado === "erro")
      ? "erro"
      : ultima.estado;
  const erros = linhas.filter((r) => r.estado === "erro").length;
  return {
    estado,
    ultimo_sucesso: sucessos.length ? Math.max(...sucessos) : null,
    bloqueios: linhas.reduce((s, r) => s + (r.bloqueios || 0), 0),
    detalhe: `${mapa.nome}; ${linhas.length} avisos por estado${erros ? `, ${erros} com erro` : ""}`,
  };
}

export type FiltrosPainel = { dias: number; setor: string | null; uf: string | null };
type Dia = { dia: string; contas: number; compras: number; empresas: number; creditos: number; buscas: number };
export type Robo = {
  frente: string;
  uf: string;
  estado: string;
  fila: number;
  feitos: number;
  achados: number;
  erros: number;
  bloqueios: number;
  por_minuto: number;
  detalhe: string;
  ultimo_sucesso: number | null;
  atualizado_em: number;
};

export async function dadosDaCarga(env: Env): Promise<DadosDaCarga | null> {
  const { versao } = await atual(env);
  const r = await env.ASSETS.fetch(`https://geomarket.local/privado/${versao}/admin.json`);
  return r.ok ? ((await r.json()) as DadosDaCarga) : null;
}

async function negocio(db: BancoMedido, dias: number) {
  const inicio = agora() - dias * 86400;
  const desde = new Date(inicio * 1000).toISOString().slice(0, 10);
  const lista = async <T>(sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).all<T>()).results;

  const contas = await lista<{ dia: string; n: number }>(
    "SELECT date(criada_em, 'unixepoch') AS dia, COUNT(*) AS n FROM conta WHERE criada_em >= ? GROUP BY dia",
    inicio,
  );
  const pagamentos = await lista<{ pacote: PacoteId; n: number; centavos: number }>(
    "SELECT pacote, COUNT(*) AS n, SUM(valor_centavos) AS centavos FROM pagamento WHERE status = 'approved' AND atualizado_em >= ? GROUP BY pacote",
    inicio,
  );
  const compras = await lista<{ dia: string; n: number; empresas: number; creditos: number }>(
    `SELECT date(criada_em, 'unixepoch') AS dia, COUNT(*) AS n, SUM(qtd) AS empresas, SUM(creditos) AS creditos
       FROM pedido WHERE criada_em >= ?
        AND NOT EXISTS (SELECT 1 FROM admin_auditoria a
                         WHERE a.acao = 'compra.admin' AND json_extract(a.para, '$.compra') = pedido.id)
      GROUP BY dia`,
    inicio,
  );
  const [ia] = await lista<{ n: number }>("SELECT COALESCE(SUM(perguntas), 0) AS n FROM ia_uso WHERE dia >= ?", desde);
  const buscas = await lista<{ busca: string; total: number; vazias: number }>(
    `SELECT query_norm AS busca, COUNT(*) AS total, SUM(resultados = 0) AS vazias
       FROM busca_evento WHERE dia >= ? GROUP BY query_norm ORDER BY total DESC`,
    desde,
  );
  const buscasDia = await lista<{ dia: string; n: number }>(
    "SELECT dia, COUNT(*) AS n FROM busca_evento WHERE dia >= ? GROUP BY dia",
    desde,
  );

  const porDia: Dia[] = Array.from({ length: dias }, (_, i) => {
    const dia = new Date((agora() - (dias - 1 - i) * 86400) * 1000).toISOString().slice(0, 10);
    const compra = compras.find((x) => x.dia === dia);
    return {
      dia,
      contas: contas.find((x) => x.dia === dia)?.n ?? 0,
      compras: compra?.n ?? 0,
      empresas: compra?.empresas ?? 0,
      creditos: compra?.creditos ?? 0,
      buscas: buscasDia.find((x) => x.dia === dia)?.n ?? 0,
    };
  });
  const soma = (campo: keyof Omit<Dia, "dia">) => porDia.reduce((s, d) => s + d[campo], 0);

  return {
    contas: soma("contas"),
    pix_aprovados: pagamentos.reduce((s, p) => s + p.n, 0),
    creditos_vendidos: pagamentos.reduce((s, p) => s + p.n * (CREDIT_PACKAGES[p.pacote]?.credits ?? 0), 0),
    valor_simulado_centavos: pagamentos.reduce((s, p) => s + p.centavos, 0),
    compras: soma("compras"),
    empresas_entregues: soma("empresas"),
    creditos_gastos: soma("creditos"),
    perguntas_ia: ia?.n ?? 0,
    buscas: soma("buscas"),
    buscas_top: buscas.slice(0, 20),
    buscas_sem_resultado: buscas
      .filter((b) => b.vazias > 0)
      .sort((a, b) => b.vazias - a.vazias)
      .slice(0, 20),
    por_dia: porDia,
  };
}

function somar(colunas: string[], partes: number[][]): Record<string, number> {
  const s = colunas.map((_, i) => partes.reduce((t, p) => t + p[i]!, 0));
  return Object.fromEntries(colunas.map((c, i) => [c, s[i]!]));
}

/** Contagens da base no recorte pedido: por UF, por setor e no total. MEI não é separado por setor. */
function base(d: DadosDaCarga, nomes: Record<string, string>, f: FiltrosPainel) {
  const ufs = Object.entries(d.ufs).filter(([uf]) => !f.uf || uf === f.uf);
  const doSetor = (div: Record<string, number[]>) =>
    f.setor ? (div[f.setor] ? [div[f.setor]!] : []) : Object.values(div);
  return {
    total: somar(d.contadores, ufs.flatMap(([, u]) => doSetor(u.div))),
    mei: f.setor ? null : ufs.reduce((s, [, u]) => s + u.mei, 0),
    por_uf: ufs.map(([uf, u]) => ({ uf, mei: f.setor ? null : u.mei, ...somar(d.contadores, doSetor(u.div)) })),
    por_setor: Object.keys(nomes)
      .filter((dv) => !f.setor || dv === f.setor)
      .map((dv) => ({
        setor: dv,
        nome: nomes[dv]!,
        ...somar(d.contadores, ufs.flatMap(([, u]) => (u.div[dv] ? [u.div[dv]!] : []))),
      }))
      .filter((s) => (s as unknown as { total: number }).total > 0)
      .sort((a, b) => (b as unknown as { total: number }).total - (a as unknown as { total: number }).total),
  };
}

/** Só agregados: nenhuma linha daqui identifica empresa ou pessoa. MEI aparece em contagem. */
export async function montarPainel(
  env: Env,
  db: BancoMedido,
  conta: AccountAiUsage,
  usage: AccountUsageClient,
  f: FiltrosPainel,
) {
  const [dados, { divisoes }] = await Promise.all([
    dadosDaCarga(env),
    lerJson<{ divisoes: Record<string, string> }>(env, "cnae"),
  ]);
  const cotas = await snapshotCotas(db, env, usage);
  const controles = await lerControles(db);
  const { results: robos } = await db.prepare("SELECT * FROM robo ORDER BY frente, uf").all<Robo>();
  const { results: optout } = await db
    .prepare("SELECT cnpj, pedido_em, canal FROM optout ORDER BY pedido_em DESC LIMIT 100")
    .all<{ cnpj: string; pedido_em: number; canal: string }>();

  return {
    filtros: f,
    setores: Object.entries(divisoes).map(([codigo, nome]) => ({ codigo, nome })),
    ufs: Object.keys(dados?.ufs ?? {}),
    versao: dados?.versao ?? null,
    base: dados && base(dados, divisoes, f),
    historico: dados?.historico ?? [],
    robos,
    fontes: FONTES.map((fonte) => ({
      ...situacaoDaFonte(fonte, robos),
      fonte,
      ligado: controles[`fonte:${fonte}`] !== "0",
    })),
    controles,
    optout: {
      total: optout.length,
      // Pode ser de empresário individual: aparece só o começo e o fim.
      pedidos: optout.map((o) => ({ cnpj: `${o.cnpj.slice(0, 2)}.•••.•••/${o.cnpj.slice(8, 12)}-••`, em: o.pedido_em, canal: o.canal })),
    },
    cotas: Object.entries(cotas.recursos).map(([recurso, v]) => ({
      recurso,
      usado: v.usado,
      teto: v.cap,
      cota_gratis: v.free_daily,
      pct: v.pct_cap,
      alerta: v.pct_cap >= 80,
    })),
    /** Tetos efetivos (KV config:cotas). Default temporário 60/60; máx. próprio 80. */
    cotas_config: {
      workers_ai_pct: cotas.config.workers_ai_pct,
      servicos_pct: cotas.config.servicos_pct,
      corte_conta_pct: cotas.config.corte_conta_pct,
      fonte: cotas.config.fonte,
      clamped: cotas.config.clamped,
      max_proprio_pct: 80,
      /** Efetivos: sem Analytics, fail-safe ≤ 60%; corte cai para 90% quando o teto passa de 60%. */
      efetivo_workers_ai_pct: cfgComFailSafe(cotas.config, !!cotas.corte_conta_disponivel).workers_ai_pct,
      efetivo_servicos_pct: cfgComFailSafe(cotas.config, !!cotas.corte_conta_disponivel).servicos_pct,
      corte_efetivo_pct: corteEfetivoPct(cotas.config),
    },
    corte_conta: {
      disponivel: cotas.corte_conta_disponivel,
      ativo: cotas.corte_conta_ativo,
      pct: cotas.account_corte_pct,
      alerta: cotas.alerta_corte,
    },
    ia: {
      ligada: controles.ia !== "0",
      conta_neurons: conta.neuronsUsed,
      conta_cota: FREE_DAILY.ai_neurons,
      trava_da_conta: conta.ok && !cotas.alerta_corte,
      limite_da_conta_pct: cotas.account_corte_pct,
      alerta: cotas.alerta_corte,
    },
    email_configurado: temEmail(env),
    negocio: await negocio(db, f.dias),
  };
}

export type Painel = Awaited<ReturnType<typeof montarPainel>>;

/** Tabelas que o painel exporta em CSV. */
export function tabelaDoPainel(p: Painel, nome: string): Array<Record<string, unknown>> | null {
  const tabelas: Record<string, Array<Record<string, unknown>>> = {
    uf: p.base?.por_uf ?? [],
    setores: p.base?.por_setor ?? [],
    cargas: p.historico,
    robos: p.robos,
    fontes: p.fontes,
    cotas: p.cotas,
    optout: p.optout.pedidos,
    dias: p.negocio.por_dia,
    buscas: p.negocio.buscas_top,
    buscas_vazias: p.negocio.buscas_sem_resultado,
  };
  return tabelas[nome] ?? null;
}

/** Resumo do dia em texto, para o e-mail do dono e para o próprio painel. */
export function resumoDoDia(p: Painel): string {
  const n = (v: number) => v.toLocaleString("pt-BR");
  const hoje = p.negocio.por_dia.at(-1)!;
  const ontem = p.negocio.por_dia.at(-2) ?? hoje;
  const parados = p.robos.filter((r) => r.estado === "erro" || r.estado === "bloqueada" || r.estado === "quebrada");
  const cotas = p.cotas.filter((c) => c.alerta);
  return [
    `Geo Market, resumo de ${ontem.dia.split("-").reverse().join("/")}`,
    "",
    `Cadastros: ${n(ontem.contas)}. Buscas: ${n(ontem.buscas)}. Compras: ${n(ontem.compras)}, com ${n(ontem.empresas)} empresas e ${n(ontem.creditos)} créditos.`,
    `Base no ar: ${p.versao ?? "nenhuma"}${p.base ? `, ${n(p.base.total.total!)} empresas à venda` : ""}.`,
    p.negocio.buscas_sem_resultado.length
      ? `Buscas sem resultado no período: ${p.negocio.buscas_sem_resultado.slice(0, 5).map((b) => b.busca).join("; ")}.`
      : "Nenhuma busca ficou sem resultado no período.",
    parados.length
      ? `Robôs com problema: ${parados.map((r) => `${r.frente}${r.uf ? ` ${r.uf}` : ""} (${r.detalhe || r.estado})`).join("; ")}.`
      : "Nenhum robô com problema.",
    cotas.length
      ? `Atenção, cota perto do limite: ${cotas.map((c) => `${c.recurso} ${c.pct}%`).join("; ")}.`
      : "Cotas do dia dentro do limite.",
    p.corte_conta?.alerta
      ? `Alerta: ${p.corte_conta.alerta} (fail-safe no teto próprio ${p.cotas_config.workers_ai_pct}% IA / ${p.cotas_config.servicos_pct}% serviços).`
      : p.corte_conta?.ativo
        ? `Corte da conta ativo (${p.corte_conta.pct}%): IA e escritas pausadas até o dia seguinte (UTC).`
        : `Tetos: IA ${p.cotas_config.workers_ai_pct}%, serviços ${p.cotas_config.servicos_pct}%, corte conta ${p.cotas_config.corte_conta_pct}%.`,
    `Pedidos de remoção: ${n(p.optout.total)}.`,
  ].join("\n");
}
