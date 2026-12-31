import {
  cidadesPorSetor,
  CREDIT_PACKAGES,
  setoresPorCidade,
  somar,
  type Contagens,
  type PacoteId,
} from "@infotech/core";
import type { BancoMedido } from "../db/medido.js";
import type { AccountAiUsage } from "../quotas/accountUsage.js";
import { snapshotCotas } from "../quotas/counters.js";
import { agora } from "../visitante.js";

/** Métricas da carga, gravadas no D1 por scripts/gerar_dados_site.py. */
type Metricas = {
  gerado_em: string;
  carga: { versao: string; fonte: string; uf_filtro: string; receita_competencia: string };
  base: { por_uf: Record<string, number> };
  cobertura: {
    leads_vitrine: number;
    niveis: Record<string, { count: number; pct: number }>;
    campos: Record<string, { count: number; pct: number; status: string }>;
  };
  evolucao: {
    fila: Array<{ pendentes: number; processados: number; erro: number; nota?: string }>;
    cargas: Array<{
      em: string;
      versao: string;
      tempo_s: number;
      linhas_vendaveis: number;
      mei_agregados: number;
      portas: Record<string, string>;
    }>;
  };
  saude: {
    workflow_mensal: { status: string; ultima_execucao: string | null; nota?: string };
    fontes: Record<
      string,
      { ligado: boolean; motivo?: string; ultimo_sucesso: string | null; bloqueios_429: number }
    >;
  };
};

export type FiltrosPainel = { dias: number; setor: string | null; uf: string | null };

type Dia = { dia: string; contas: number; compras: number; empresas: number; creditos: number; buscas: number };

async function negocio(db: BancoMedido, dias: number) {
  const inicio = agora() - dias * 86400;
  const desde = new Date(inicio * 1000).toISOString().slice(0, 10);
  const lista = async <T>(sql: string, ...p: unknown[]) =>
    (await db.prepare(sql).bind(...p).all<T>()).results;

  const contas = await lista<{ dia: string; n: number }>(
    "SELECT date(criada_em, 'unixepoch') AS dia, COUNT(*) AS n FROM conta WHERE criada_em >= ? GROUP BY dia",
    inicio,
  );
  const pagamentos = await lista<{ pacote: PacoteId; n: number; centavos: number }>(
    "SELECT pacote, COUNT(*) AS n, SUM(valor_centavos) AS centavos FROM pagamento WHERE status = 'approved' AND atualizado_em >= ? GROUP BY pacote",
    inicio,
  );
  const compras = await lista<{ dia: string; n: number; empresas: number; creditos: number }>(
    `SELECT date(criada_em, 'unixepoch') AS dia, COUNT(*) AS n, SUM(qtd_leads) AS empresas, SUM(creditos) AS creditos
       FROM compra WHERE criada_em >= ? GROUP BY dia`,
    inicio,
  );
  const [ia] = await lista<{ n: number }>(
    "SELECT COALESCE(SUM(perguntas), 0) AS n FROM ia_uso WHERE dia >= ?",
    desde,
  );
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
    creditos_vendidos: pagamentos.reduce(
      (s, p) => s + p.n * (CREDIT_PACKAGES[p.pacote]?.credits ?? 0),
      0,
    ),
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

/** Só agregados: nenhuma linha daqui identifica empresa ou pessoa. MEI aparece em contagem. */
export async function montarPainel(
  db: BancoMedido,
  contagens: Contagens,
  conta: AccountAiUsage,
  f: FiltrosPainel,
) {
  const carga = await db
    .prepare("SELECT payload_json FROM metrica_carga LIMIT 1")
    .first<{ payload_json: string }>();
  const m: Metricas | null = carga && JSON.parse(carga.payload_json);
  const cotas = await snapshotCotas(db);
  const ufSemDados = Boolean(f.uf && f.uf !== contagens.uf);
  const total = somar(contagens, ufSemDados ? "nenhuma" : null, f.setor);

  return {
    filtros: f,
    setores: Object.entries(contagens.divisoes).map(([codigo, nome]) => ({ codigo, nome })),
    ufs: [contagens.uf],
    carga: m && {
      versao: m.carga.versao,
      competencia: m.carga.receita_competencia,
      fonte: m.carga.fonte,
      gerado_em: m.gerado_em,
    },
    base: {
      total,
      por_uf: ufSemDados ? [] : [{ uf: contagens.uf, ...total }],
      por_setor: ufSemDados
        ? []
        : setoresPorCidade(contagens).filter((s) => !f.setor || s.codigo === f.setor),
      por_cidade: ufSemDados ? [] : cidadesPorSetor(contagens, f.setor),
    },
    cobertura: m && {
      total: m.cobertura.leads_vitrine,
      niveis: Object.entries(m.cobertura.niveis).map(([nivel, v]) => ({
        nivel,
        qtd: v.count,
        pct: v.pct,
      })),
      campos: Object.entries(m.cobertura.campos).map(([campo, v]) => ({
        campo,
        qtd: v.count,
        pct: v.pct,
        status: v.status,
      })),
    },
    cargas: m?.evolucao.cargas ?? [],
    fila: m?.evolucao.fila.at(-1) ?? null,
    saude: {
      workflow: m?.saude.workflow_mensal ?? null,
      fontes: Object.entries(m?.saude.fontes ?? {}).map(([fonte, v]) => ({
        fonte,
        ligado: v.ligado,
        motivo: v.motivo ?? null,
        ultimo_sucesso: v.ultimo_sucesso,
        bloqueios_429: v.bloqueios_429,
      })),
      cotas: Object.entries(cotas.recursos).map(([recurso, v]) => ({
        recurso,
        usado: v.usado,
        teto: v.cap,
        cota_gratis: v.free_daily,
        pct: v.pct_cap,
      })),
      ia_conta: {
        neurons: conta.neuronsUsed,
        trava_ativa: conta.ok,
        limite_pct: Math.round(cotas.account_ai_soft_limit * 100),
      },
    },
    negocio: await negocio(db, f.dias),
  };
}

export type Painel = Awaited<ReturnType<typeof montarPainel>>;

/** Tabelas que o painel exporta em CSV. */
export function tabelaDoPainel(p: Painel, nome: string): Array<Record<string, unknown>> | null {
  const tabelas: Record<string, Array<Record<string, unknown>>> = {
    uf: p.base.por_uf,
    setores: p.base.por_setor,
    cidades: p.base.por_cidade,
    cobertura: p.cobertura?.campos ?? [],
    cargas: p.cargas.map(({ portas, ...c }) => ({ ...c, ...portas })),
    fontes: p.saude.fontes,
    cotas: p.saude.cotas,
    dias: p.negocio.por_dia,
    buscas: p.negocio.buscas_top,
    buscas_vazias: p.negocio.buscas_sem_resultado,
  };
  return tabelas[nome] ?? null;
}
