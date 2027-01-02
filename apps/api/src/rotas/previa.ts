import { descompactar, SUBTIPO_MINIMO_FILTRO } from "@infotech/core";
import { Hono } from "hono";
import { adminDaSessao } from "../admin/auth.js";
import { registrarNomesVistos } from "../admin/auditoria.js";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { jaCompradas } from "../compra/cotacao.js";
import { retirados } from "../compra/optout.js";
import { atual, conferirLinhas, etiquetasDe } from "../dados/pacote.js";
import { chaveDosDados, lerRegistros } from "../dados/registros.js";
import { hojeUtc } from "../quotas/counters.js";
import { subtipoPublico } from "../subtipos.js";
import { agora, contaExistente } from "../visitante.js";

const MAXIMO = 5;
/** Admin e clientes com compras podem pedir os nomes das empresas à vista na lista (rolagem). */
const MAXIMO_LISTA = 60;

const PRECISAO_POR_NIVEL: Record<number, string> = {
  1: "rooftop",
  2: "rua",
  3: "cep",
  4: "bairro",
  5: "municipio",
};

/** "RESTAURANTE SABOR DA CASA" → "RE••••• SA••• DA". Nunca aplicado a pessoa natural, que sai sem nome. */
export function mascarar(nome: string): string {
  return nome
    .split(/\s+/)
    .slice(0, 3)
    .map((p) => (p.length <= 3 ? p : p.slice(0, 2) + "•".repeat(Math.min(5, p.length - 2))))
    .join(" ");
}

function parseExtra(extra: string): Record<string, unknown> {
  if (!extra) return {};
  try {
    const v = JSON.parse(extra);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Tipo de negócio, com a mesma confiança mínima do filtro. */
function tipoDe(ex: Record<string, unknown>): string | null {
  const s = ex.subtipo as { id: number; c: number } | undefined;
  return s && s.c >= SUBTIPO_MINIMO_FILTRO ? (subtipoPublico(s.id)?.nome ?? null) : null;
}

function reputacaoDeExtra(ex: Record<string, unknown>) {
  const r = ex.reputacao as { nota?: number; avaliacoes?: number; fonte?: string; url?: string } | undefined;
  if (!r || typeof r.nota !== "number" || r.nota < 1 || r.nota > 5) return null;
  return {
    nota: Number(r.nota.toFixed(1)),
    avaliacoes: typeof r.avaliacoes === "number" ? r.avaliacoes : null,
    fonte: typeof r.fonte === "string" && r.fonte ? r.fonte : "publica",
    url: typeof r.url === "string" && r.url.startsWith("http") ? r.url : null,
  };
}

function sinaisDeExtra(ex: Record<string, unknown>) {
  const ficha = ex.ficha as { sinais?: { whatsapp?: boolean; delivery?: string[]; tech?: string[] } } | undefined;
  const s = ficha?.sinais;
  const horario = typeof ex.horario === "string" && ex.horario ? ex.horario : null;
  const redes = ["instagram", "facebook", "linkedin", "youtube", "tiktok"].filter((k) => typeof ex[k] === "string" && ex[k]);
  if (!s && !horario && !redes.length) return null;
  return {
    whatsapp: Boolean(s?.whatsapp),
    delivery: Array.isArray(s?.delivery) ? s.delivery.slice(0, 5) : [],
    tech: Array.isArray(s?.tech) ? s.tech.slice(0, 6) : [],
    horario,
    redes,
  };
}

const rotulo = (texto: string | undefined) =>
  (texto ?? "").replace(/[^\p{L}\p{N} ·,.()/-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 90);

/**
 * Quem pode ver nome sem máscara, decidido só no servidor:
 * - admin com sessão válida: todas as empresas (menos empresário individual);
 * - cliente logado: só as empresas que a conta dele já comprou.
 * Os demais continuam com o nome parcial.
 */
async function quemVeNomes(c: Parameters<typeof adminDaSessao>[0]) {
  const admin = await adminDaSessao(c);
  const conta = await contaExistente(c, c.get("db"));
  const compradas = admin || !conta ? new Map<number, number>() : await jaCompradas(c.get("db"), conta);
  return { admin, conta, compradas };
}

/** Até cinco nomes com parte escondida, para o cliente conferir se a busca é a que ele quer. Também registra a busca. */

/** Teto de linhas por UF devolvidas ao filtro. Hoje o D1 tem poucas centenas de linhas de robô no total. */
const LIMITE_SINAIS = 5000;
const UFS = new Set("AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" "));

/**
 * Linhas da UF (posição no pacote) com site, cardápio ou nota achados pelos robôs e gravados no D1.
 * O pacote publicado só recebe isso na carga mensal; até lá os filtros "Com site", "Com cardápio" e
 * "Com nota de clientes" somam estas linhas. Só números de linha: nenhum nome, CNPJ ou contato.
 * A tabela só recebe pessoa jurídica (MEI e empresário individual são recusados na gravação).
 */
export type Atividade = { situacao: "ativa" | "incerta" | "possivelmente_fechada" | "fechada"; ultima_avaliacao: string | null };

/**
 * "Em atividade" a partir da data da avaliação mais recente (só a data) ou de "permanentemente fechado".
 * Até 12 meses: ativa; de 12 a 24: incerta; mais de 24: possivelmente fechada; fechada quando a fonte diz.
 */
export function atividadeDe(dadosJson: string | null | undefined, hoje = new Date()): Atividade | null {
  if (!dadosJson) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(dadosJson) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!d || typeof d !== "object") return null;
  const data = typeof d.nota_data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.nota_data) ? d.nota_data : null;
  if (d.fechado_permanente === true) return { situacao: "fechada", ultima_avaliacao: data };
  if (!data) return null;
  const meses = (hoje.getTime() - Date.parse(data + "T00:00:00Z")) / (30.4375 * 86_400_000);
  if (!Number.isFinite(meses) || meses < 0) return null;
  return { situacao: meses <= 12 ? "ativa" : meses <= 24 ? "incerta" : "possivelmente_fechada", ultima_avaliacao: data };
}

export const sinaisRobos = new Hono<Ctx>().get("/api/enriquecimento/sinais", async (c) => {
  const uf = (c.req.query("uf") ?? "").toUpperCase();
  if (!UFS.has(uf)) throw new ErroDeUso(400, "UF inválida.");
  const { versao } = await atual(c.env);
  const saida = { versao, uf, site: [] as number[], cardapio: [] as number[], nota: [] as number[], cortado: false };
  try {
    const { results } = await c
      .get("db")
      .prepare(
        "SELECT linha, site, cardapio_url, cardapio_itens, nota FROM enriquecimento" +
          " WHERE versao = ? AND uf = ?" +
          " AND ((site IS NOT NULL AND site <> '') OR (cardapio_url IS NOT NULL AND cardapio_url <> '')" +
          " OR cardapio_itens > 0 OR nota IS NOT NULL)" +
          " LIMIT ?",
      )
      .bind(versao, uf, LIMITE_SINAIS + 1)
      .all<{ linha: number; site: string | null; cardapio_url: string | null; cardapio_itens: number; nota: number | null }>();
    saida.cortado = results.length > LIMITE_SINAIS;
    for (const r of results.slice(0, LIMITE_SINAIS)) {
      if (!Number.isInteger(r.linha) || r.linha < 0) continue;
      if (typeof r.site === "string" && /^https?:\/\//i.test(r.site)) saida.site.push(r.linha);
      if ((typeof r.cardapio_url === "string" && r.cardapio_url !== "") || r.cardapio_itens > 0) saida.cardapio.push(r.linha);
      if (r.nota !== null && r.nota >= 1 && r.nota <= 5) saida.nota.push(r.linha);
    }
  } catch {
    // Tabela ainda não migrada: os filtros seguem só com o pacote.
  }
  c.header("Cache-Control", "public, max-age=300");
  return c.json(saida);
});

export const previa = new Hono<Ctx>().get("/api/previa", async (c) => {
  const db = c.get("db");
  const q = c.req.query();
  const uf = q.uf ?? "";
  const quem = await quemVeNomes(c);
  const listaAmpliada = Boolean(quem.admin) || quem.compradas.size > 0;
  const linhas = descompactar(q.l ?? "").slice(0, listaAmpliada ? MAXIMO_LISTA : MAXIMO);
  await conferirLinhas(c.env, uf, linhas);

  const fora = await retirados(c.env, db);
  const { versao } = await atual(c.env);
  const [registros, { etiqueta }] = await Promise.all([
    lerRegistros(c.env, versao, uf, linhas),
    chaveDosDados(c.env),
  ]);

  const visiveis = registros.filter((r) => !fora.has(etiqueta(r.cnpj)));
  const cnpjs = visiveis.map((r) => r.cnpj);
  // Etiqueta de cada linha, para saber se a conta já comprou a empresa (vale entre versões da base).
  const etiquetas =
    !quem.admin && quem.compradas.size > 0 && visiveis.length
      ? await etiquetasDe(c.env, uf, visiveis.map((r) => r.linha))
      : null;

  // Busca nota/avaliações e precisão geo atualizadas no D1 (até 5 CNPJs, consulta por PK).
  const repMap = new Map<string, { nota: number; avaliacoes: number | null; fonte: string; url: string | null }>();
  const geoMap = new Map<string, { nivel: number; precisao: string; fonte: string }>();
  // Site e cardápio achados pelos robôs ficam no D1; o pacote publicado só recebe isso na carga mensal.
  const siteMap = new Map<string, { site: boolean; cardapio: boolean }>();
  let atividadeD = new Map<string, Atividade | null>();
  if (cnpjs.length > 0) {
    const ph = cnpjs.map(() => "?").join(",");
    try {
      const [enr, fD, geo] = await Promise.all([
        db.prepare(`SELECT cnpj, nota, avaliacoes, site, cardapio_url, cardapio_itens FROM enriquecimento WHERE cnpj IN (${ph})`).bind(...cnpjs).all<{ cnpj: string; nota: number | null; avaliacoes: number | null; site: string | null; cardapio_url: string | null; cardapio_itens: number }>(),
        db.prepare(`SELECT cnpj, fonte, fonte_url, dados_json FROM enriquecimento_frente WHERE cnpj IN (${ph}) AND frente = 'D'`).bind(...cnpjs).all<{ cnpj: string; fonte: string; fonte_url: string | null; dados_json: string | null }>(),
        db.prepare(`SELECT cnpj, nivel, precisao, fonte FROM geo_enriquecimento WHERE cnpj IN (${ph})`).bind(...cnpjs).all<{ cnpj: string; nivel: number; precisao: string; fonte: string }>(),
      ]);
      const fonteD = new Map(fD.results.map((x) => [x.cnpj, { fonte: x.fonte, url: x.fonte_url }]));
      atividadeD = new Map(fD.results.map((x) => [x.cnpj, atividadeDe(x.dados_json)]));
      for (const r of enr.results) {
        siteMap.set(r.cnpj, {
          site: typeof r.site === "string" && /^https?:\/\//i.test(r.site),
          cardapio: (typeof r.cardapio_url === "string" && r.cardapio_url !== "") || r.cardapio_itens > 0,
        });
        if (r.nota !== null && r.nota >= 1 && r.nota <= 5) {
          const fd = fonteD.get(r.cnpj);
          repMap.set(r.cnpj, {
            nota: Number(r.nota.toFixed(1)),
            avaliacoes: r.avaliacoes,
            fonte: fd?.fonte || "publica",
            url: fd?.url ?? null,
          });
        }
      }
      for (const g of geo.results) {
        geoMap.set(g.cnpj, { nivel: g.nivel, precisao: g.precisao, fonte: g.fonte });
      }
    } catch {
      // Tabelas ainda não migradas em algum ambiente local: segue com os dados do pacote.
    }
  }

  const nome = rotulo(q.q);
  if (nome) {
    const total = Math.min(5_000_000, Math.max(0, Math.floor(Number(q.total)) || 0));
    await db
      .prepare(
        "INSERT INTO busca_evento (id, dia, query_norm, uf, cnae2, resultados, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), hojeUtc(), nome, uf, /^\d{2}$/.test(q.dv ?? "") ? q.dv : null, total, agora())
      .all();
  }
  let abertos = 0;
  const nomeAberto = (r: (typeof visiveis)[number], i: number) => {
    // Empresário individual (2135): o nome é o da pessoa. Continua "Empresário individual" para todos.
    if (r.pn) return {};
    const comprada = etiquetas !== null && quem.compradas.has(etiquetas[i]!);
    if (!quem.admin && !comprada) return {};
    abertos++;
    return {
      nome: r.fantasia || r.razao || mascarar(r.fantasia || r.razao),
      razao: r.razao || null,
      fantasia: r.fantasia || null,
      aberto: quem.admin ? ("admin" as const) : ("compra" as const),
    };
  };

  const resposta = {
    admin: Boolean(quem.admin),
    empresas: visiveis.map((r, i) => {
      const ex = parseExtra(r.extra);
      const geoD1 = geoMap.get(r.cnpj);
      // Regra de privacidade: empresário individual (2135 / pn) fica no máximo no nível de bairro/setor.
      const nivelBase = r.pn ? Math.max(4, r.nivel || 4) : geoD1 && (r.nivel === 0 || geoD1.nivel < r.nivel) ? geoD1.nivel : r.nivel;
      const precisaoBase = r.pn ? "bairro" : geoD1 && (r.nivel === 0 || geoD1.nivel < r.nivel) ? geoD1.precisao : (PRECISAO_POR_NIVEL[nivelBase] ?? "nao_localizado");
      const fonteGeo = r.pn ? "ibge_setor" : geoD1 && (r.nivel === 0 || geoD1.nivel < r.nivel) ? geoD1.fonte : "cnefe";
      const capitalNum = r.capital ? Number(String(r.capital).replace(",", ".")) : null;
      return {
        linha: r.linha,
        nome: r.pn ? "Empresário individual" : mascarar(r.fantasia || r.razao),
        ...nomeAberto(r, i),
        cnpj: `${r.cnpj.slice(0, 2)}.•••.•••/${r.cnpj.slice(8, 12)}-••`,
        tipo: tipoDe(ex),
        rua: r.pn || !r.logradouro ? null : mascarar(r.logradouro),
        reputacao: repMap.get(r.cnpj) ?? reputacaoDeExtra(ex),
        // Sinal de funcionamento: só para pessoa jurídica e só quando há data ou fechamento informado.
        atividade: r.pn ? null : (atividadeD.get(r.cnpj) ?? atividadeDe(JSON.stringify(ex))),
        geo: { nivel: nivelBase, precisao: precisaoBase, fonte: fonteGeo },
        capital: capitalNum !== null && Number.isFinite(capitalNum) && capitalNum > 0 ? capitalNum : null,
        unidades: r.unidades || 1,
        simples: Boolean(r.simples),
        sinais: sinaisDeExtra(ex),
        // Só que existe: o endereço do site é entregue na compra.
        site: !r.pn && Boolean(siteMap.get(r.cnpj)?.site),
        cardapio: !r.pn && Boolean(siteMap.get(r.cnpj)?.cardapio),
      };
    }),
  };
  if (quem.admin && abertos > 0) {
    // Só contagens: nenhum nome nem CNPJ vai para a auditoria.
    await registrarNomesVistos(db, quem.admin, { uf, empresas: visiveis.length, abertos });
  }
  return c.json(resposta);
});

export function exigirVersao(versao: unknown, noAr: string): void {
  if (versao === noAr) return;
  throw new ErroDeUso(409, "A base foi atualizada. Refaça a busca para usar os dados novos.", { versao: noAr });
}
