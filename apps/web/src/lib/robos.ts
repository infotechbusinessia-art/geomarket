import { numero, plural } from "./formato";

/** Resposta de GET /api/admin/robos-painel. Só totais: nenhuma linha identifica empresa ou pessoa. */
export type PainelRobos = {
  gerado_em: number;
  cache_s: number;
  github: { ok: boolean; erro: string | null; consultado_em: number };
  fluxos: Fluxo[];
  frentes: FrenteRobo[];
  progresso: {
    base_a_venda: number;
    empresas_no_d1: number;
    sites: number;
    cardapios: number;
    notas: number;
    frentes: Array<{ frente: string; nome: string; verificadas: number; achados: number; empresas_no_d1: number; base_a_venda: number }>;
    por_uf: ProgressoUf[];
    geo: { gravadas: number; por_nivel: Record<string, number>; ufs: string[]; ultima_rodada_processados: number; ultima_rodada_melhorados: number };
  };
  evolucao: DiaEvolucao[];
  evolucao_nota: string;
  cotas: {
    d1_escritas: { usado: number; teto: number; gratis: number };
    d1_leituras: { usado: number; teto: number; gratis: number };
    nominatim: { gravadas_hoje: number; processados_ultima_rodada_hoje: number; limite_dia: number; nota: string };
    tavily: { usadas_mes: number; limite_mes: number };
    common_crawl: { usadas_mes: number; limite_mes: number };
    gemini_d: { buscas_ultimo_aviso: Record<string, number>; bloqueios: string[] };
    /** Quando os robôs avisaram os contadores do mês; sem aviso, os zeros de Tavily e Common Crawl não valem. */
    contadores_em: number | null;
  };
  execucoes: Array<{ id: string; uf: string; inicio: number; fim: number | null; estado: string; frentes: Array<{ frente: string; estado: string; fila: number; achados: number }> }>;
};
export type Fluxo = {
  id: string;
  nome: string;
  agenda: string;
  situacao: string;
  rodando_desde: number | null;
  ultima: { inicio: number; fim: number | null; conclusao: string | null; evento: string; url: string } | null;
  proxima: number;
  historico: Array<{ inicio: number; fim: number | null; status: string; conclusao: string | null; evento: string }>;
};
export type FrenteRobo = {
  frente: string;
  nome: string;
  fluxo: string;
  situacao: string;
  ultimo_aviso: number | null;
  proxima: number;
  ultima_rodada: { ufs: string[]; fila: number; feitos: number; achados: number; erros: number };
  estados_por_uf: Record<string, number>;
  por_uf: Array<{ uf: string; estado: string; fila: number; feitos: number; achados: number; erros: number; bloqueios: number; atualizado_em: number }>;
};
export type ProgressoUf = {
  uf: string;
  base_a_venda: number | null;
  empresas_no_d1: number;
  verificadas: Record<string, number>;
  sites: number;
  cardapios: number;
  notas: number;
  geo: number;
};
export type DiaEvolucao = { dia: string; empresas: number; sites: number; cardapios: number; notas: number; geo: number };

const FUSO = "America/Sao_Paulo";
const partesDoDia = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" });
const relogio = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" });

/** "2027-01-02", no dia de Brasília. */
export const diaBrasilia = (s: number) => partesDoDia.format(s * 1000);
export const horaBrasilia = (s: number) => relogio.format(s * 1000);
export const diaCurto = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

/** "hoje às 14:03", "ontem às 07:07" ou "10/01 às 06:17", sempre no horário de Brasília. */
export function quando(s: number, agora: number): string {
  const dia = diaBrasilia(s);
  const perto = [-1, 0, 1].find((d) => diaBrasilia(agora + d * 86400) === dia);
  const nome = perto === undefined ? diaCurto(dia) + (dia.slice(0, 4) === diaBrasilia(agora).slice(0, 4) ? "" : `/${dia.slice(0, 4)}`) : ["ontem", "hoje", "amanhã"][perto + 1]!;
  return `${nome} às ${horaBrasilia(s)}`;
}

export function duracao(segundos: number): string {
  const min = Math.round(segundos / 60);
  if (min < 1) return "menos de 1 min";
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

/** Percentual que não vira 0% quando há algo nem 100% quando falta algo: a base à venda tem milhões. */
export function pctFino(parte: number, todo: number): string {
  if (!todo) return "-";
  const p = (100 * parte) / todo;
  if (p < 10) return `${p.toLocaleString("pt-BR", { maximumSignificantDigits: 2 })}%`;
  return `${(Math.floor(p * 10 + 1e-9) / 10).toLocaleString("pt-BR")}%`;
}

const ACHADOS: Record<string, [um: string, varios: string, campo?: "sites" | "cardapios" | "notas"]> = {
  A: ["empresa com sanção ou dívida", "empresas com sanção ou dívida"],
  B: ["site", "sites", "sites"],
  C: ["cardápio", "cardápios", "cardapios"],
  D: ["nota", "notas", "notas"],
};
/** Achados de uma frente num estado. A resposta não separa sanções e dívidas por UF, então A volta null. */
export const achadosNaUf = (u: ProgressoUf, frente: string) => {
  const campo = ACHADOS[frente]?.[2];
  return campo ? u[campo] : null;
};

/**
 * "54 sites de 80 empresas verificadas na frente B". Um site pode ter vindo de outra fonte sem a frente
 * ter passado na empresa: se há mais achados que verificadas, o denominador certo é o banco do site.
 */
export function achadosDe(frente: string, achados: number, verificadas: number, noBanco: number): { texto: string; todo: number } {
  const [um, varios] = ACHADOS[frente] ?? ["achado", "achados"];
  const oque = plural(achados, um, varios);
  if (achados > verificadas) return { texto: `${oque} de ${plural(noBanco, "empresa", "empresas")} no banco do site`, todo: noBanco };
  return { texto: `${oque} de ${plural(verificadas, "empresa verificada", "empresas verificadas")} na frente ${frente}`, todo: verificadas };
}

/** Um ponto por dia, do primeiro até hoje: dia sem gravação repete o acumulado do anterior. */
export function serieDiaria(evolucao: DiaEvolucao[], hoje: string): DiaEvolucao[] {
  const serie: DiaEvolucao[] = [];
  const porDia = new Map(evolucao.map((e) => [e.dia, e]));
  const dias = [...porDia.keys(), hoje].sort();
  for (let t = Date.parse(dias[0]!); t <= Date.parse(dias.at(-1)!); t += 86_400_000) {
    const dia = new Date(t).toISOString().slice(0, 10);
    const ponto = porDia.get(dia) ?? (serie.length ? { ...serie.at(-1)!, dia } : null);
    if (ponto) serie.push(ponto);
  }
  return serie;
}

/** Topo redondo do eixo: 1, 2, 4, 5 ou 10 vezes uma potência de dez, a partir de 2. */
export function topoDoEixo(maior: number): number {
  if (maior <= 2) return 2;
  const base = 10 ** Math.floor(Math.log10(maior));
  return [1, 2, 4, 5, 10].map((m) => m * base).find((t) => t >= maior)!;
}

export const resumoDoHistorico = (h: Fluxo["historico"]) => {
  const erros = h.filter((x) => x.conclusao && !BOAS.has(x.conclusao)).length;
  const andando = h.filter((x) => x.status !== "completed").length;
  return [plural(h.length, "execução recente", "execuções recentes"), erros ? `${numero(erros)} sem sucesso` : "nenhuma falha", andando ? `${numero(andando)} em andamento` : ""].filter(Boolean).join(", ");
};
const BOAS = new Set(["success", "skipped", "neutral"]);

type Documento = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
/**
 * Chama `pedir` a cada `ms` só com a aba do navegador à vista. Ao voltar, pede na hora se já passou do prazo.
 * Devolve a função que para tudo.
 */
export function repetirEnquantoVisivel(pedir: () => void, ms: number, doc: Documento = document): () => void {
  let ultimo = Date.now();
  let espera: ReturnType<typeof setTimeout> | undefined;
  const agendar = () => {
    clearTimeout(espera);
    if (doc.hidden) return;
    espera = setTimeout(() => {
      ultimo = Date.now();
      pedir();
      agendar();
    }, Math.max(0, ms - (Date.now() - ultimo)));
  };
  doc.addEventListener("visibilitychange", agendar);
  agendar();
  return () => {
    clearTimeout(espera);
    doc.removeEventListener("visibilitychange", agendar);
  };
}
