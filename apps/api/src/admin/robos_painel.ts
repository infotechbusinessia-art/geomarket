import { FREE_DAILY } from "@infotech/core";
import type { Env } from "../ambiente.js";
import { lerControles } from "../controle.js";
import type { BancoMedido } from "../db/medido.js";
import { lerCotasConfig } from "../quotas/config.js";
import { lerUso } from "../quotas/counters.js";
import { agora } from "../visitante.js";
import { dadosDaCarga } from "./painel.js";

/**
 * Tela "Evolução e robôs" do admin. Só leitura e só agregados: nenhuma linha daqui identifica empresa ou pessoa.
 * Fontes: tabelas robo, robo_execucao, enriquecimento, geo_enriquecimento, uso_dia e controle (D1),
 * o admin.json da carga (contagem da base à venda, arquivo estático) e a API pública do GitHub Actions.
 * Tudo fica em cache na memória do Worker por CACHE_S segundos, então a atualização automática de 60 s
 * quase não gasta leitura do D1.
 */
export const CACHE_S = 60;
const REPO = "infotechbusinessia-art/geomarket";
const HORA = 3600;
/** Atraso tolerado do agendador do GitHub (ele costuma atrasar horas) antes de marcar "atrasado". */
const FOLGA_S = 3 * HORA;

type Situacao = "rodando" | "ok" | "erro" | "atrasado" | "desligada" | "nunca_rodou";

export type RoboLinha = {
  frente: string;
  uf: string;
  estado: string;
  fila: number;
  feitos: number;
  achados: number;
  erros: number;
  bloqueios: number;
  detalhe: string;
  ultimo_sucesso: number | null;
  atualizado_em: number;
};

type Execucao = { id: string; uf: string; inicio: number; fim: number | null; estado: string; resumo_json: string };

export type CorridaGitHub = {
  workflow: string;
  evento: string;
  status: string;
  conclusao: string | null;
  inicio: number;
  fim: number | null;
  url: string;
};

const FRENTES: Record<string, { nome: string; bit: number }> = {
  A: { nome: "A · Reputação e identidade (sanções e dívidas)", bit: 1 },
  B: { nome: "B · Site e contatos", bit: 2 },
  C: { nome: "C · Cardápio", bit: 4 },
  D: { nome: "D · Notas e avaliações", bit: 8 },
  G: { nome: "G · Geocodificação (Nominatim)", bit: 0 },
};

const FLUXOS = [
  {
    id: "enriquecimento",
    arquivo: "enriquecimento.yml",
    nome: "Enriquecimento (frentes A a D)",
    frentes: ["A", "B", "C", "D"],
    agenda: { horas: [2, 8, 14, 20], minuto: 23 },
    agenda_texto: "4 vezes ao dia, 23:23, 05:23, 11:23 e 17:23 (Brasília)",
  },
  {
    id: "geocodificar",
    arquivo: "geocodificar.yml",
    nome: "Geocodificação (frente G)",
    frentes: ["G"],
    agenda: { horas: [3, 9, 15, 21], minuto: 17 },
    agenda_texto: "4 vezes ao dia, 00:17, 06:17, 12:17 e 18:17 (Brasília), até 250 por vez",
  },
  {
    id: "monitor",
    arquivo: "monitor.yml",
    nome: "Monitoramento diário (resumo por e-mail)",
    frentes: [],
    agenda: { horas: [10], minuto: 7 },
    agenda_texto: "1 vez ao dia, 07:07 (Brasília)",
  },
  {
    id: "mensal",
    arquivo: "monthly-etl.yml",
    nome: "Carga mensal do Brasil",
    frentes: [],
    agenda: { horas: [9], minuto: 17, dias: [10, 28] as [number, number] },
    agenda_texto: "todo dia do 10 ao 28, 06:17 (Brasília); só trabalha quando sai mês novo da Receita",
  },
] as const;

/** Próximo horário agendado (UTC) depois de `depois`. */
export function proximoAgendado(agenda: { horas: readonly number[]; minuto: number; dias?: readonly [number, number] }, depois: number): number {
  const base = new Date(depois * 1000);
  for (let d = 0; d < 40; d++) {
    const dia = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + d));
    const dm = dia.getUTCDate();
    if (agenda.dias && (dm < agenda.dias[0] || dm > agenda.dias[1])) continue;
    for (const h of agenda.horas) {
      const t = Math.floor(dia.getTime() / 1000) + h * HORA + agenda.minuto * 60;
      if (t > depois) return t;
    }
  }
  return depois;
}

/** Último horário agendado (UTC) até `ate`. */
export function ultimoAgendado(agenda: { horas: readonly number[]; minuto: number; dias?: readonly [number, number] }, ate: number): number {
  let ultimo = ate;
  for (let i = 0; i < 40; i++) {
    // anda para trás procurando o agendamento anterior
    const candidato = proximoAnterior(agenda, ultimo);
    if (candidato <= ate) return candidato;
    ultimo = candidato - 1;
  }
  return ate;
}

function proximoAnterior(agenda: { horas: readonly number[]; minuto: number; dias?: readonly [number, number] }, antes: number): number {
  const base = new Date(antes * 1000);
  for (let d = 0; d < 40; d++) {
    const dia = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() - d));
    const dm = dia.getUTCDate();
    if (agenda.dias && (dm < agenda.dias[0] || dm > agenda.dias[1])) continue;
    for (const h of [...agenda.horas].reverse()) {
      const t = Math.floor(dia.getTime() / 1000) + h * HORA + agenda.minuto * 60;
      if (t < antes) return t;
    }
  }
  return antes;
}

const diaBrt = (ts: number) => new Date((ts - 3 * HORA) * 1000).toISOString().slice(0, 10);

function lerJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Situação de uma frente a partir das linhas por UF que ela avisou. */
export function situacaoDaFrente(linhas: RoboLinha[], fluxoRodando: boolean, ultimoFluxo: number | null, ts: number, agenda: { horas: readonly number[]; minuto: number }) {
  if (!linhas.length) return fluxoRodando ? "rodando" : "nunca_rodou";
  if (linhas.some((l) => l.estado === "rodando") || fluxoRodando) return "rodando";
  const ultimo = Math.max(...linhas.map((l) => l.atualizado_em));
  // A linha mais recente de cada UF: se todas as UFs tocadas na última rodada deram erro, a frente está com erro.
  const recentes = linhas.filter((l) => l.atualizado_em >= ultimo - 6 * HORA);
  const ativas = recentes.filter((l) => l.estado !== "desligada");
  if (recentes.length && !ativas.length) return "desligada";
  if (ativas.length && ativas.every((l) => l.estado === "erro" || l.estado === "quebrada")) return "erro";
  const referencia = Math.max(ultimo, ultimoFluxo ?? 0);
  const esperado = ultimoAgendado(agenda, ts - FOLGA_S);
  if (referencia < esperado) return "atrasado";
  return "ok";
}

let cache: { em: number; dados: unknown } | null = null;
let githubCache: { em: number; dados: CorridaGitHub[] | null; erro: string | null } | null = null;

async function corridasDoGitHub(ts: number): Promise<{ dados: CorridaGitHub[] | null; erro: string | null; em: number }> {
  if (githubCache && ts - githubCache.em < 120) return githubCache;
  try {
    // Uma consulta por workflow: a carga mensal roda pouco e sumiria de uma lista única das mais recentes.
    const listas = await Promise.all(
      FLUXOS.map(async (f) => {
        const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${f.arquivo}/runs?per_page=8`, {
          headers: { accept: "application/vnd.github+json", "user-agent": "geomarket-admin" },
          signal: AbortSignal.timeout(6000),
        });
        if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
        const j = (await r.json()) as { workflow_runs?: Array<Record<string, unknown>> };
        return (j.workflow_runs ?? []).map((w) => ({ ...w, path: `.github/workflows/${f.arquivo}` }));
      }),
    );
    const j: { workflow_runs: Array<Record<string, unknown>> } = { workflow_runs: listas.flat() };
    const dados = (j.workflow_runs ?? []).map((w) => ({
      workflow: String(w.path ?? "").split("/").pop() ?? "",
      evento: String(w.event ?? ""),
      status: String(w.status ?? ""),
      conclusao: w.conclusion == null ? null : String(w.conclusion),
      inicio: Math.floor(Date.parse(String(w.run_started_at ?? w.created_at)) / 1000),
      fim: w.status === "completed" ? Math.floor(Date.parse(String(w.updated_at)) / 1000) : null,
      url: String(w.html_url ?? ""),
    }));
    githubCache = { em: ts, dados, erro: null };
  } catch (e) {
    githubCache = { em: ts, dados: githubCache?.dados ?? null, erro: e instanceof Error ? e.message : "GitHub indisponível" };
  }
  return githubCache;
}

export async function montarRobosPainel(env: Env, db: BancoMedido, opcoes: { semGitHub?: boolean } = {}) {
  const ts = agora();
  if (cache && ts - cache.em < CACHE_S) return { ...(cache.dados as object), cache: true };

  const lista = async <T>(sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).all<T>()).results;
  const [robos, execucoes, porUf, porDia, geo, geoDia, uso, cfg, controles, carga] = await Promise.all([
    lista<RoboLinha>("SELECT frente, uf, estado, fila, feitos, achados, erros, bloqueios, detalhe, ultimo_sucesso, atualizado_em FROM robo ORDER BY frente, uf"),
    lista<Execucao>("SELECT id, uf, inicio, fim, estado, resumo_json FROM robo_execucao ORDER BY inicio DESC LIMIT 150"),
    lista<{ uf: string; empresas: number; a: number; b: number; c: number; d: number; sites: number; cardapios: number; notas: number; sancoes: number }>(
      `SELECT uf, COUNT(*) AS empresas,
              SUM((frentes_ok & 1) <> 0) AS a, SUM((frentes_ok & 2) <> 0) AS b,
              SUM((frentes_ok & 4) <> 0) AS c, SUM((frentes_ok & 8) <> 0) AS d,
              SUM(site IS NOT NULL AND site <> '') AS sites,
              SUM(cardapio_itens > 0 OR (cardapio_url IS NOT NULL AND cardapio_url <> '')) AS cardapios,
              SUM(nota IS NOT NULL) AS notas,
              SUM(sancao = 1 OR divida = 1) AS sancoes
         FROM enriquecimento GROUP BY uf`,
    ),
    lista<{ dia: string; empresas: number; sites: number; cardapios: number; notas: number }>(
      `SELECT date(atualizado_em, 'unixepoch', '-3 hours') AS dia, COUNT(*) AS empresas,
              SUM(site IS NOT NULL AND site <> '') AS sites,
              SUM(cardapio_itens > 0 OR (cardapio_url IS NOT NULL AND cardapio_url <> '')) AS cardapios,
              SUM(nota IS NOT NULL) AS notas
         FROM enriquecimento WHERE atualizado_em >= ? GROUP BY dia ORDER BY dia`,
      ts - 60 * 86400,
    ),
    lista<{ uf: string; nivel: number; n: number }>("SELECT uf, nivel, COUNT(*) AS n FROM geo_enriquecimento GROUP BY uf, nivel"),
    lista<{ dia: string; n: number }>(
      "SELECT date(atualizado_em, 'unixepoch', '-3 hours') AS dia, COUNT(*) AS n FROM geo_enriquecimento WHERE atualizado_em >= ? GROUP BY dia ORDER BY dia",
      ts - 60 * 86400,
    ),
    lerUso(db),
    lerCotasConfig(env.KV),
    lerControles(db),
    dadosDaCarga(env).catch(() => null),
  ]);
  const gh = opcoes.semGitHub ? { dados: null, erro: "desligado", em: ts } : await corridasDoGitHub(ts);

  // Base à venda por UF (contagem da carga mensal; índice 0 = total).
  const baseUf: Record<string, number> = {};
  for (const [uf, u] of Object.entries(carga?.ufs ?? {})) baseUf[uf] = Object.values(u.div).reduce((s, v) => s + (v[0] ?? 0), 0);
  const baseTotal = Object.values(baseUf).reduce((s, v) => s + v, 0);

  const corridas = gh.dados ?? [];
  const doFluxo = (arquivo: string) => corridas.filter((c) => c.workflow === arquivo);

  const fluxos = FLUXOS.map((f) => {
    const rs = doFluxo(f.arquivo);
    const atual = rs.find((r) => r.status !== "completed") ?? null;
    const ultima = rs.find((r) => r.status === "completed") ?? null;
    const proxima = proximoAgendado(f.agenda, ts);
    let situacao: Situacao;
    if (atual) situacao = "rodando";
    else if (!ultima) situacao = gh.dados ? "nunca_rodou" : "nunca_rodou";
    else if (ultima.conclusao && !["success", "skipped", "neutral"].includes(ultima.conclusao)) situacao = "erro";
    else if (ultima.inicio < ultimoAgendado(f.agenda, ts - FOLGA_S)) situacao = "atrasado";
    else situacao = "ok";
    return {
      id: f.id,
      nome: f.nome,
      arquivo: f.arquivo,
      agenda: f.agenda_texto,
      situacao,
      rodando_desde: atual?.inicio ?? null,
      ultima: ultima ? { inicio: ultima.inicio, fim: ultima.fim, conclusao: ultima.conclusao, evento: ultima.evento, url: ultima.url } : null,
      proxima,
      historico: rs.slice(0, 8).map((r) => ({ inicio: r.inicio, fim: r.fim, status: r.status, conclusao: r.conclusao, evento: r.evento })),
    };
  });

  const fluxoDaFrente = (frente: string) => FLUXOS.find((f) => (f.frentes as readonly string[]).includes(frente))!;
  const frentes = Object.entries(FRENTES).map(([frente, info]) => {
    const linhas = robos.filter((r) => r.frente === frente);
    const fluxo = fluxoDaFrente(frente);
    const fx = fluxos.find((x) => x.id === fluxo.id)!;
    const situacao = situacaoDaFrente(linhas, fx.situacao === "rodando", fx.ultima?.inicio ?? null, ts, fluxo.agenda);
    const ultimo = linhas.length ? Math.max(...linhas.map((l) => l.atualizado_em)) : null;
    // Última rodada: as UFs avisadas nas 6 horas antes do último aviso da frente.
    const rodada = ultimo ? linhas.filter((l) => l.atualizado_em >= ultimo - 6 * HORA) : [];
    const estados: Record<string, number> = {};
    for (const l of linhas) estados[l.estado] = (estados[l.estado] ?? 0) + 1;
    return {
      frente,
      nome: info.nome,
      fluxo: fluxo.id,
      situacao,
      ultimo_aviso: ultimo,
      proxima: fx.proxima,
      ultima_rodada: {
        ufs: rodada.map((l) => l.uf).filter(Boolean),
        fila: rodada.reduce((s, l) => s + l.fila, 0),
        feitos: rodada.reduce((s, l) => s + l.feitos, 0),
        achados: rodada.reduce((s, l) => s + l.achados, 0),
        erros: rodada.reduce((s, l) => s + l.erros, 0),
      },
      estados_por_uf: estados,
      por_uf: linhas.map((l) => ({
        uf: l.uf,
        estado: l.estado,
        fila: l.fila,
        feitos: l.feitos,
        achados: l.achados,
        erros: l.erros,
        bloqueios: l.bloqueios,
        detalhe: l.detalhe,
        atualizado_em: l.atualizado_em,
      })),
    };
  });

  // Progresso por frente: empresas verificadas (bit em frentes_ok) e o que foi achado.
  const soma = (k: keyof (typeof porUf)[number]) => porUf.reduce((s, u) => s + num(u[k]), 0);
  const noD1 = soma("empresas");
  const verificadas = { A: soma("a"), B: soma("b"), C: soma("c"), D: soma("d") };
  const achadosFrente = { A: soma("sancoes"), B: soma("sites"), C: soma("cardapios"), D: soma("notas") };
  const progressoFrentes = (["A", "B", "C", "D"] as const).map((f) => ({
    frente: f,
    nome: FRENTES[f]!.nome,
    verificadas: verificadas[f],
    achados: achadosFrente[f],
    empresas_no_d1: noD1,
    base_a_venda: baseTotal,
  }));

  const geoPorUf: Record<string, { total: number; niveis: Record<string, number> }> = {};
  for (const g of geo) {
    const x = (geoPorUf[g.uf] ??= { total: 0, niveis: {} });
    x.total += g.n;
    x.niveis[String(g.nivel)] = (x.niveis[String(g.nivel)] ?? 0) + g.n;
  }
  const geoTotal = geo.reduce((s, g) => s + g.n, 0);
  const gLinhas = robos.filter((r) => r.frente === "G");

  const progressoUf = [...new Set([...porUf.map((u) => u.uf), ...Object.keys(geoPorUf)])].sort().map((uf) => {
    const u = porUf.find((x) => x.uf === uf);
    return {
      uf,
      base_a_venda: baseUf[uf] ?? null,
      empresas_no_d1: u?.empresas ?? 0,
      verificadas: { A: u?.a ?? 0, B: u?.b ?? 0, C: u?.c ?? 0, D: u?.d ?? 0 },
      sites: u?.sites ?? 0,
      cardapios: u?.cardapios ?? 0,
      notas: u?.notas ?? 0,
      geo: geoPorUf[uf]?.total ?? 0,
      geo_niveis: geoPorUf[uf]?.niveis ?? {},
    };
  });

  // Evolução: acumulado por dia (Brasília) pela data da última gravação de cada linha.
  const dias = [...new Set([...porDia.map((d) => d.dia), ...geoDia.map((d) => d.dia)])].sort();
  let acc = { empresas: 0, sites: 0, cardapios: 0, notas: 0, geo: 0 };
  const antes = {
    empresas: noD1 - porDia.reduce((s, d) => s + d.empresas, 0),
    sites: soma("sites") - porDia.reduce((s, d) => s + d.sites, 0),
    cardapios: soma("cardapios") - porDia.reduce((s, d) => s + d.cardapios, 0),
    notas: soma("notas") - porDia.reduce((s, d) => s + d.notas, 0),
    geo: geoTotal - geoDia.reduce((s, d) => s + d.n, 0),
  };
  acc = { ...antes };
  const evolucao = dias.map((dia) => {
    const d = porDia.find((x) => x.dia === dia);
    const g = geoDia.find((x) => x.dia === dia);
    acc = {
      empresas: acc.empresas + (d?.empresas ?? 0),
      sites: acc.sites + (d?.sites ?? 0),
      cardapios: acc.cardapios + (d?.cardapios ?? 0),
      notas: acc.notas + (d?.notas ?? 0),
      geo: acc.geo + (g?.n ?? 0),
    };
    return { dia, ...acc };
  });
  if (!evolucao.length) evolucao.push({ dia: diaBrt(ts), empresas: noD1, sites: soma("sites"), cardapios: soma("cardapios"), notas: soma("notas"), geo: geoTotal });

  // Cotas e contadores dos serviços.
  const fracao = Math.min(0.8, Math.max(0, (cfg.servicos_pct ?? 60) / 100));
  const tetoEscritas = Math.floor(FREE_DAILY.d1_writes * fracao);
  const tetoLeituras = Math.floor(FREE_DAILY.d1_reads * fracao);
  const ultimoResumo = execucoes.find((e) => e.uf === "");
  const resumo = ultimoResumo ? lerJson(ultimoResumo.resumo_json) : {};
  const hoje = diaBrt(ts);
  const geoHoje = geoDia.find((d) => d.dia === hoje)?.n ?? 0;
  const gHoje = gLinhas.filter((l) => diaBrt(l.atualizado_em) === hoje);
  const gemini = frentes.find((f) => f.frente === "D");
  const buscasD = { google_gemini: 0, groq_compound: 0 } as Record<string, number>;
  const bloqueiosD = new Set<string>();
  for (const l of gemini?.por_uf ?? []) {
    const m = /buscas=\{([^}]*)\}/.exec(l.detalhe);
    if (m) for (const par of m[1]!.split(",")) {
      const [k, v] = par.split(":").map((s) => s.trim().replace(/'/g, ""));
      if (k) buscasD[k] = (buscasD[k] ?? 0) + (Number(v) || 0);
    }
    const b = /bloqueios=\[([^\]]*)\]/.exec(l.detalhe);
    if (b) for (const x of b[1]!.split(",")) if (x.trim()) bloqueiosD.add(x.trim().replace(/'/g, ""));
  }

  const dados = {
    gerado_em: ts,
    cache_s: CACHE_S,
    cache: false,
    github: { ok: Boolean(gh.dados), erro: gh.erro, consultado_em: gh.em },
    fluxos,
    frentes,
    progresso: {
      base_a_venda: baseTotal,
      empresas_no_d1: noD1,
      sites: soma("sites"),
      cardapios: soma("cardapios"),
      notas: soma("notas"),
      frentes: progressoFrentes,
      por_uf: progressoUf,
      geo: {
        gravadas: geoTotal,
        por_nivel: geo.reduce<Record<string, number>>((o, g) => ({ ...o, [String(g.nivel)]: (o[String(g.nivel)] ?? 0) + g.n }), {}),
        ufs: Object.keys(geoPorUf).sort(),
        ultima_rodada_processados: gLinhas.reduce((s, l) => s + l.feitos, 0),
        ultima_rodada_melhorados: gLinhas.reduce((s, l) => s + l.achados, 0),
      },
    },
    evolucao,
    evolucao_nota:
      "Acumulado por dia (Brasília) pela data da última gravação de cada empresa no banco do site. Uma empresa reprocessada conta no dia do reprocessamento.",
    cotas: {
      dia_utc: uso && new Date(ts * 1000).toISOString().slice(0, 10),
      d1_escritas: { usado: uso.d1_gravadas, teto: tetoEscritas, gratis: FREE_DAILY.d1_writes, pct_geomarket: Math.round(fracao * 100) },
      d1_leituras: { usado: uso.d1_lidas, teto: tetoLeituras, gratis: FREE_DAILY.d1_reads },
      nominatim: {
        gravadas_hoje: geoHoje,
        processados_ultima_rodada_hoje: gHoje.reduce((s, l) => s + l.feitos, 0),
        limite_dia: 1000,
        nota: "O banco não guarda o número de chamadas ao Nominatim. 'Gravadas hoje' conta empresas geocodificadas hoje; 'processados' soma o último aviso de cada UF rodada hoje.",
      },
      tavily: { usadas_mes: num(resumo.tavily_usadas_mes), limite_mes: 900, configurada: null },
      common_crawl: { usadas_mes: num(resumo.cc_usadas_mes), limite_mes: 1500 },
      gemini_d: { buscas_ultimo_aviso: buscasD, bloqueios: [...bloqueiosD] },
      contadores_em: ultimoResumo?.inicio ?? null,
    },
    controles,
    execucoes: execucoes.slice(0, 30).map((e) => {
      const r = lerJson(e.resumo_json);
      const frentesDaExecucao = ["A", "B", "C", "D"]
        .filter((f) => r[f] && typeof r[f] === "object")
        .map((f) => {
          const x = r[f] as Record<string, unknown>;
          return { frente: f, estado: String(x.estado ?? ""), fila: num(x.fila), achados: num(x.achados) };
        });
      return { id: e.id, uf: e.uf, inicio: e.inicio, fim: e.fim, estado: e.estado, frentes: frentesDaExecucao };
    }),
  };
  cache = { em: ts, dados };
  return dados;
}

/** Só para os testes. */
export function limparCacheRobosPainel() {
  cache = null;
  githubCache = null;
}
