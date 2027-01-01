import { cleanCnpj, gerarCsv, semCpf, SUBTIPO_MINIMO_FILTRO, validateCnpj, type Celula, type Cidades, type Cnae } from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Contexto, type Ctx, type Env } from "../ambiente.js";
import { lerJson } from "../dados/pacote.js";
import { lerRegistros, type Registro } from "../dados/registros.js";
import type { BancoMedido } from "../db/medido.js";
import { ESTADOS, FRENTES, limpo, paraBusca } from "../enriquecimento/lote.js";
import { classificador, subtipoPublico } from "../subtipos.js";
import { agora } from "../visitante.js";
import { exigirAdmin } from "./auth.js";
import { exigirAuditoria, gravarComAuditoria } from "./auditoria.js";

const POR_PAGINA = 50;
const POR_ARQUIVO = 1000;
export const LIMITE_EXPORTAR_DIA = 20_000;
/** Linhas examinadas por página. Filtro raro devolve o que achou e um cursor, em vez de ler a tabela inteira. */
const EXAMINA = 5_000;
const EXAMINA_ARQUIVO = 20_000;
const VALIDADE_DO_RESUMO = 5 * 60_000;

type Linha = {
  cnpj: string;
  versao: string;
  linha: number;
  uf: string;
  municipio: number;
  cnae: string;
  nome: string;
  nome_busca: string;
  subtipo: number;
  subtipo_conf: number;
  subtipo_origem: string;
  site: string | null;
  cardapio_url: string | null;
  cardapio_itens: number;
  preco_faixa: number;
  nota: number | null;
  avaliacoes: number | null;
  sancao: number | null;
  divida: number | null;
  frentes_ok: number;
  atualizado_em: number;
};

const NOME_DA_FRENTE = { A: "Sanções e dívida", B: "Site e redes", C: "Cardápio, produtos e tipo", D: "Reputação" } as const;
const verificacao = (v: number | null) => (v === null ? "nao_verificado" : v ? "sim" : "nao");

type Lugares = Map<number, string>;
const lugares = new WeakMap<object, Promise<Lugares>>();
function nomesDasCidades(env: Env): Promise<Lugares> {
  let p = lugares.get(env.ASSETS);
  if (!p) {
    p = lerJson<Cidades>(env, "cidades").then((c) => new Map(c.ib.map((ib, i) => [ib, c.nome[i]!])));
    p.catch(() => lugares.delete(env.ASSETS));
    lugares.set(env.ASSETS, p);
  }
  return p;
}

function resumida(l: Linha, cidades: Lugares) {
  return {
    cnpj: l.cnpj,
    nome: l.nome,
    uf: l.uf,
    municipio: l.municipio,
    cidade: cidades.get(l.municipio) ?? null,
    cnae: l.cnae,
    subtipo: l.subtipo ? { ...subtipoPublico(l.subtipo), confianca: l.subtipo_conf, origem: l.subtipo_origem } : null,
    revisar: precisaRevisar(l),
    site: l.site,
    cardapio: l.cardapio_url || l.cardapio_itens ? { url: l.cardapio_url, itens: l.cardapio_itens, faixa: l.preco_faixa || null } : null,
    nota: l.nota,
    avaliacoes: l.avaliacoes,
    sancao: verificacao(l.sancao),
    divida: verificacao(l.divida),
    frentes: Object.fromEntries(FRENTES.map((f, i) => [f, Boolean(l.frentes_ok & (1 << i))])),
    atualizado_em: l.atualizado_em,
  };
}

const precisaRevisar = (l: Pick<Linha, "subtipo_conf" | "subtipo_origem">) =>
  l.subtipo_conf < SUBTIPO_MINIMO_FILTRO && l.subtipo_origem !== "admin";

type Filtro = { sql: string[]; params: unknown[] };
type Consulta = {
  /** Condições que usam índice e delimitam o que é examinado. */
  faixa: Filtro;
  /** As outras, aplicadas ao que foi examinado. */
  resto: Filtro;
  ordem: "recentes" | "nome";
  usados: Record<string, string>;
};

const NUMERO = /^\d{1,10}$/;
const errado = (campo: string): never => {
  throw new ErroDeUso(400, `Filtro inválido: ${campo}.`);
};

function lerFiltros(q: Record<string, string>): Consulta {
  const faixa: Filtro = { sql: [], params: [] };
  const resto: Filtro = { sql: [], params: [] };
  const por = (f: Filtro, sql: string, ...params: unknown[]) => {
    f.sql.push(sql);
    f.params.push(...params);
  };
  const usados = Object.fromEntries(
    ["q", "uf", "municipio", "cnae", "grupo", "subtipo", "conf_min", "conf_max", "revisar", "frente", "estado", "site", "cardapio", "sancao", "divida", "nota_min", "desde", "ordem"]
      .filter((k) => q[k])
      .map((k) => [k, semCpf(q[k]!.slice(0, 120)).trim()]),
  );
  let ordem: Consulta["ordem"] = q.ordem === "nome" ? "nome" : "recentes";
  if (q.ordem && !["nome", "recentes"].includes(q.ordem)) errado("ordem");

  if (q.q) {
    const cnpj = cleanCnpj(q.q);
    if (validateCnpj(cnpj)) por(faixa, "cnpj = ?", cnpj);
    else {
      const nome = paraBusca(q.q).slice(0, 80);
      if (nome.length < 2) errado("escreva ao menos duas letras do nome ou o CNPJ inteiro");
      por(faixa, "nome_busca >= ? AND nome_busca < ?", nome, `${nome}\uffff`);
      ordem = "nome";
    }
  }
  if (q.uf && !/^[A-Z]{2}$/.test(q.uf)) errado("uf");
  if (q.cnae) {
    const dig = q.cnae.replace(/\D/g, "");
    if (dig.length < 2 || dig.length > 7) errado("cnae");
    por(resto, "cnae LIKE ?", `${dig}%`);
  }
  if (q.subtipo && !(NUMERO.test(q.subtipo) && (q.subtipo === "0" || classificador.porId(Number(q.subtipo))))) errado("subtipo");
  // O índice (uf, subtipo, data) só serve com os dois.
  const junto = q.uf && q.subtipo && ordem === "recentes" && !q.q ? faixa : resto;
  if (q.uf) por(junto, "uf = ?", q.uf);
  if (q.subtipo) por(junto, "subtipo = ?", Number(q.subtipo));
  if (q.municipio) por(resto, "municipio = ?", /^\d{7}$/.test(q.municipio) ? Number(q.municipio) : errado("municipio"));
  if (q.grupo) {
    const ids = classificador.subtipos.filter((s) => s.grupo === q.grupo).map((s) => s.id);
    if (!ids.length) errado("grupo");
    por(resto, `subtipo IN (${ids.join(",")})`);
  }
  for (const [k, sinal] of [["conf_min", ">="], ["conf_max", "<="]] as const) {
    if (q[k]) por(resto, `subtipo_conf ${sinal} ?`, NUMERO.test(q[k]!) ? Number(q[k]) : errado(k));
  }
  if (q.revisar) por(resto, `subtipo_conf < ${SUBTIPO_MINIMO_FILTRO} AND subtipo_origem <> 'admin'`);
  if (q.estado && !q.frente) errado("escolha a frente junto com a situação");
  if (q.frente) {
    if (!(FRENTES as readonly string[]).includes(q.frente)) errado("frente");
    const existe = "EXISTS (SELECT 1 FROM enriquecimento_frente f WHERE f.cnpj = e.cnpj AND f.frente = ?";
    if (!q.estado) por(resto, `${existe})`, q.frente);
    else if (q.estado === "nao_verificada") por(resto, `NOT ${existe})`, q.frente);
    else if ((ESTADOS as readonly string[]).includes(q.estado)) por(resto, `${existe} AND f.estado = ?)`, q.frente, q.estado);
    else errado("estado");
  }
  const simNao = (campo: string, sim: string, nao: string) => {
    if (q[campo]) por(resto, q[campo] === "sim" ? sim : q[campo] === "nao" ? nao : errado(campo));
  };
  simNao("site", "site IS NOT NULL", "site IS NULL");
  simNao("cardapio", "(cardapio_itens > 0 OR cardapio_url IS NOT NULL)", "cardapio_itens = 0 AND cardapio_url IS NULL");
  for (const k of ["sancao", "divida"] as const) {
    if (q[k] === "nao_verificado") por(resto, `${k} IS NULL`);
    else simNao(k, `${k} = 1`, `${k} = 0`);
  }
  if (q.nota_min) por(resto, "nota >= ?", /^\d(\.\d)?$/.test(q.nota_min) ? Number(q.nota_min) : errado("nota_min"));
  if (q.desde) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(q.desde) ? Date.parse(`${q.desde}T00:00:00Z`) / 1000 : NaN;
    por(ordem === "recentes" ? faixa : resto, "atualizado_em >= ?", Number.isFinite(t) ? t : errado("desde"));
  }
  return { faixa, resto, ordem, usados };
}

/** O cursor é a última empresa examinada: chave da ordem e CNPJ. */
function lerCursor(bruto: string | undefined, ordem: Consulta["ordem"]): [chave: string | number, cnpj: string] | null {
  if (!bruto) return null;
  const [cnpj = "", ...chave] = bruto.split("~");
  const texto = chave.join("~");
  if (!/^[0-9A-Z]{14}$/.test(cnpj) || (ordem === "recentes" ? !NUMERO.test(texto) : texto.length > 120)) errado("cursor");
  return [ordem === "recentes" ? Number(texto) : texto, cnpj];
}

async function procurar(db: BancoMedido, c: Consulta, cursor: ReturnType<typeof lerCursor>, quantas: number, examina: number) {
  const chave = c.ordem === "nome" ? "nome_busca" : "atualizado_em";
  const seta = c.ordem === "nome" ? "ASC" : "DESC";
  const faixa = [...c.faixa.sql];
  const pFaixa = [...c.faixa.params];
  if (cursor) {
    // A primeira parte delimita a leitura no índice; a segunda desempata.
    faixa.push(`${chave} ${seta === "ASC" ? ">=" : "<="} ? AND (${chave} <> ? OR cnpj > ?)`);
    pFaixa.push(cursor[0], cursor[0], cursor[1]);
  }
  const onde = faixa.length ? `WHERE ${faixa.join(" AND ")}` : "";
  const ordem = `ORDER BY ${chave} ${seta}, cnpj`;
  const { results } = await db
    .prepare(
      `SELECT * FROM (SELECT * FROM enriquecimento ${onde} ${ordem} LIMIT ${examina}) AS e
        ${c.resto.sql.length ? `WHERE ${c.resto.sql.join(" AND ")}` : ""} ${ordem} LIMIT ${quantas + 1}`,
    )
    .bind(...pFaixa, ...c.resto.params)
    .all<Linha>();
  const marca = (l: Pick<Linha, "cnpj" | "nome_busca" | "atualizado_em">) => `${l.cnpj}~${l[chave]}`;
  if (results.length > quantas) return { linhas: results.slice(0, quantas), cursor: marca(results[quantas - 1]!), parcial: false };
  if (!c.resto.sql.length) return { linhas: results, cursor: null, parcial: false };
  const ultima = await db
    .prepare(`SELECT cnpj, nome_busca, atualizado_em FROM enriquecimento ${onde} ${ordem} LIMIT 1 OFFSET ${examina - 1}`)
    .bind(...pFaixa)
    .first<Linha>();
  return { linhas: results, cursor: ultima && marca(ultima), parcial: Boolean(ultima) };
}

/** Contagens de cobertura, numa passada só pela tabela. */
async function cobertura(db: BancoMedido) {
  const { results } = await db
    .prepare(
      `SELECT uf, subtipo, COUNT(*) AS total, SUM(subtipo_conf < ${SUBTIPO_MINIMO_FILTRO} AND subtipo_origem <> 'admin') AS revisar,
              ${FRENTES.map((f, i) => `SUM((frentes_ok & ${1 << i}) > 0) AS ${f}`).join(", ")},
              SUM(site IS NOT NULL) AS site, SUM(cardapio_itens > 0 OR cardapio_url IS NOT NULL) AS cardapio, SUM(nota IS NOT NULL) AS nota,
              SUM(sancao IS 1) AS sancao, SUM(sancao IS NULL) AS sancao_nao_verificada, MAX(atualizado_em) AS ultima
         FROM enriquecimento GROUP BY uf, subtipo`,
    )
    .all<Record<string, number> & { uf: string }>();
  const CAMPOS = ["total", "revisar", ...FRENTES, "site", "cardapio", "nota", "sancao", "sancao_nao_verificada"] as const;
  const zero = () => Object.fromEntries(CAMPOS.map((k) => [k, 0])) as Record<(typeof CAMPOS)[number], number>;
  const total = zero();
  const ufs = new Map<string, ReturnType<typeof zero>>();
  const tipos = new Map<number, ReturnType<typeof zero>>();
  for (const r of results) {
    const uf = ufs.get(r.uf) ?? zero();
    const tipo = tipos.get(r.subtipo!) ?? zero();
    for (const k of CAMPOS) for (const s of [total, uf, tipo]) s[k] += r[k] ?? 0;
    ufs.set(r.uf, uf);
    tipos.set(r.subtipo!, tipo);
  }
  const maiores = <T extends { total: number }>(x: T[]) => x.sort((a, b) => b.total - a.total);
  return {
    total,
    ultima: Math.max(0, ...results.map((r) => r.ultima ?? 0)) || null,
    por_uf: maiores([...ufs].map(([uf, n]) => ({ uf, ...n }))),
    por_subtipo: maiores([...tipos].map(([id, n]) => ({ ...(subtipoPublico(id) ?? { id: 0, chave: "", nome: "Não identificado", grupo: "" }), ...n }))),
    calculado_em: agora(),
  };
}
const resumos = new WeakMap<object, { ate: number; dados: Awaited<ReturnType<typeof cobertura>> }>();

type LinhaDaFrente = { frente: string; estado: string; fonte: string; fonte_url: string | null; dados_json: string | null; motivo: string; em: number };

const CAMPO = { fantasia: "nome fantasia", razao: "razão social", site: "texto do site", cnae: "atividade (CNAE)", ia: "leitura do site por IA", admin: "correção manual" } as Record<string, string>;

/** Por que este tipo: as evidências de agora e, se houver, de quem é a palavra final. */
function explicar(l: Linha, r: Registro | null, doSite: string, correcao: { por: string; em: number } | null) {
  const regra = classificador.classificar({ cnae: l.cnae, fantasia: r ? r.fantasia : l.nome, razao: r?.razao, site: doSite });
  const evidencias = regra.evidencias.map((e) => ({ ...e, onde: CAMPO[e.campo] ?? e.campo }));
  const lidas = evidencias.map((e) => (e.campo === "cnae" ? `a atividade ${e.termo} indica este tipo (${e.pontos})` : `“${e.termo}” no ${e.onde} (${e.pontos})`));
  const texto = correcao
    ? "Corrigido à mão. A correção vence as regras e a IA."
    : l.subtipo_origem === "ia"
      ? "O nome e o site não bastaram; a IA escolheu na lista de tipos desta atividade."
      : lidas.length
        ? `Evidências: ${lidas.join("; ")}.`
        : "Nem o nome, nem o site, nem a atividade indicam um tipo.";
  return {
    ...(l.subtipo ? subtipoPublico(l.subtipo) : { id: 0, chave: "", nome: "Não identificado", grupo: "" }),
    confianca: l.subtipo_conf,
    origem: l.subtipo_origem,
    correcao,
    revisar: precisaRevisar(l),
    explicacao: texto,
    evidencias,
    ambiguo: regra.ambiguo,
    candidatos: regra.candidatos.map(([id, pontos]) => ({ ...subtipoPublico(id), pontos })),
    permitidos: classificador.permitidos(l.cnae).map((s) => ({ id: s.id, nome: s.nome })),
  };
}

const lerDados = (texto: string | null): Record<string, unknown> => (texto ? (JSON.parse(texto) as Record<string, unknown>) : {});
const textoDe = (v: unknown) => (typeof v === "string" ? v : "");

async function detalhar(c: Contexto, l: Linha) {
  const db = c.get("db");
  const [frentes, correcoes, pedidos, geos] = (await db.batch([
    db.prepare("SELECT * FROM enriquecimento_frente WHERE cnpj = ?").bind(l.cnpj),
    db.prepare("SELECT por, em FROM subtipo_correcao WHERE cnpj = ?").bind(l.cnpj),
    db.prepare("SELECT por, em, atendido_em FROM enriquecimento_pedido WHERE cnpj = ?").bind(l.cnpj),
    db.prepare("SELECT lat, lon, nivel, precisao, fonte, atualizado_em FROM geo_enriquecimento WHERE cnpj = ?").bind(l.cnpj),
  ])) as unknown as [{ results: LinhaDaFrente[] }, { results: { por: string; em: number }[] }, { results: Record<string, unknown>[] }, { results: { lat: number; lon: number; nivel: number; precisao: string; fonte: string; atualizado_em: number }[] }];
  // Os contatos não ficam no D1: vêm do registro cifrado, e só se a posição ainda for desta empresa.
  let r: Registro | null = null;
  try {
    r = (await lerRegistros(c.env, l.versao, l.uf, [l.linha]))[0] ?? null;
  } catch (erro) {
    console.warn("registro cifrado indisponível", (erro as Error).message);
  }
  if (r && r.cnpj !== l.cnpj) r = null;
  // Empresário individual não deveria estar aqui. Se a natureza mudou na base nova, nada dele aparece.
  if (r?.pn) throw new ErroDeUso(404, "Empresa não encontrada no enriquecimento.");

  const por = new Map(frentes.results.map((f) => [f.frente, f]));
  const dosite = lerDados(por.get("C")?.dados_json ?? null);
  const [cidades, cnae] = await Promise.all([nomesDasCidades(c.env), lerJson<Cnae>(c.env, "cnae")]);
  return {
    ...resumida(l, cidades),
    atividade: cnae.subs.find(([x]) => x === l.cnae)?.[1] ?? null,
    base: l.versao,
    cadastro: r && {
      razao: semCpf(r.razao).trim(),
      fantasia: semCpf(r.fantasia).trim(),
      inicio: r.inicio,
      porte: r.porte,
      matriz: r.matriz,
      unidades: r.unidades,
      telefones: [r.fone1, r.fone2].filter(Boolean),
      email: r.email || null,
      contato_do_contador: r.foneContador || r.emailContador,
      endereco: [r.logradouro, r.numero].filter(Boolean).join(", ") || null,
      bairro: r.bairro || null,
      cep: r.cep || null,
    },
    cadastro_indisponivel: r ? null : "O registro cifrado deste mês não está no servidor ou a base mudou. Ele volta quando o robô reler a empresa.",
    subtipo: explicar(l, r, `${textoDe(dosite.resumo)} ${textoDe(dosite.cozinha)}`, correcoes.results[0] ?? null),
    frentes: FRENTES.map((f) => {
      const x = por.get(f);
      return {
        frente: f,
        nome: NOME_DA_FRENTE[f],
        estado: x?.estado ?? "nao_verificada",
        fonte: x?.fonte || null,
        endereco: x?.fonte_url ?? null,
        em: x?.em ?? null,
        motivo: x?.motivo || null,
        dados: lerDados(x?.dados_json ?? null),
      };
    }),
    geo: geos.results[0] ?? null,
    pedido: pedidos.results[0] ?? null,
  };
}

async function empresaDaRota(c: Contexto): Promise<Linha> {
  const cnpj = cleanCnpj(c.req.param("cnpj") ?? "");
  if (!validateCnpj(cnpj)) throw new ErroDeUso(400, "Confira o CNPJ: ele não é válido.");
  const l = await c.get("db").prepare("SELECT * FROM enriquecimento WHERE cnpj = ?").bind(cnpj).first<Linha>();
  if (l) return l;
  await exigirAuditoria(c.get("db"), await exigirAdmin(c), "empresas.ver", { cnpj, achou: false });
  throw new ErroDeUso(404, "Empresa não encontrada no enriquecimento.");
}

const COLUNAS: Array<[titulo: string, valor: (l: ReturnType<typeof resumida>) => Celula]> = [
  ["CNPJ", (l) => l.cnpj],
  ["Nome", (l) => l.nome],
  ["UF", (l) => l.uf],
  ["Cidade", (l) => l.cidade],
  ["CNAE", (l) => l.cnae],
  ["Tipo", (l) => l.subtipo?.nome],
  ["Confiança", (l) => l.subtipo?.confianca],
  ["Origem do tipo", (l) => l.subtipo?.origem],
  ["Site", (l) => l.site],
  ["Cardápio", (l) => l.cardapio?.url],
  ["Itens do cardápio", (l) => l.cardapio?.itens],
  ["Nota", (l) => l.nota],
  ["Avaliações", (l) => l.avaliacoes],
  ["Sanção", (l) => SITUACAO[l.sancao]],
  ["Dívida ativa", (l) => SITUACAO[l.divida]],
  ["Atualizado em", (l) => new Date(l.atualizado_em * 1000).toISOString().slice(0, 10)],
];
const SITUACAO: Record<string, string> = { sim: "Sim", nao: "Não", nao_verificado: "Não verificado" };

/** Lista paginada pelo número da linha: serve à auditoria e ao histórico dos robôs. */
const antesDe = (c: Contexto) => {
  const v = c.req.query("cursor");
  if (v && !NUMERO.test(v)) errado("cursor");
  return v ? Number(v) : Number.MAX_SAFE_INTEGER;
};

/** Tudo aqui passa por `exigirAdmin` (rotas.ts), e nenhum dado sai sem ficar registrado em `admin_auditoria`. */
export const empresas = new Hono<Ctx>()
  .get("/api/admin/empresas", async (c) => {
    const db = c.get("db");
    const filtros = lerFiltros(c.req.query());
    const r = await procurar(db, filtros, lerCursor(c.req.query("cursor"), filtros.ordem), POR_PAGINA, EXAMINA);
    const cidades = await nomesDasCidades(c.env);
    await exigirAuditoria(db, await exigirAdmin(c), "empresas.buscar", { filtros: filtros.usados, quantidade: r.linhas.length });
    return c.json({ empresas: r.linhas.map((l) => resumida(l, cidades)), cursor: r.cursor, parcial: r.parcial });
  })

  .get("/api/admin/empresas/resumo", async (c) => {
    const db = c.get("db");
    let guardado = resumos.get(c.env.DB);
    if (!guardado || guardado.ate < Date.now()) {
      guardado = { ate: Date.now() + VALIDADE_DO_RESUMO, dados: await cobertura(db) };
      resumos.set(c.env.DB, guardado);
    }
    await exigirAuditoria(db, await exigirAdmin(c), "empresas.resumo", { total: guardado.dados.total.total });
    return c.json(guardado.dados);
  })

  .get("/api/admin/empresas/exportar", async (c) => {
    const db = c.get("db");
    const por = await exigirAdmin(c);
    const filtros = lerFiltros(c.req.query());
    const inicioDoDiaUtc = Math.floor(agora() / 86_400) * 86_400;
    const uso = await db
      .prepare(
        "SELECT COALESCE(SUM(CAST(json_extract(para, '$.quantidade') AS INTEGER)), 0) AS total FROM admin_auditoria WHERE em >= ? AND acao = 'empresas.exportar'",
      )
      .bind(inicioDoDiaUtc)
      .first<{ total: number }>();
    const usadoHoje = Number(uso?.total ?? 0);
    const restante = LIMITE_EXPORTAR_DIA - usadoHoje;
    if (restante <= 0) {
      throw new ErroDeUso(429, "Limite diário de exportação atingido (20.000 linhas por dia). Tente novamente amanhã (UTC).", {
        usado: usadoHoje,
        limite_dia: LIMITE_EXPORTAR_DIA,
      });
    }
    const limiteChamada = Math.min(POR_ARQUIVO, restante);
    const r = await procurar(db, filtros, lerCursor(c.req.query("cursor"), filtros.ordem), limiteChamada, EXAMINA_ARQUIVO);
    const cidades = await nomesDasCidades(c.env);
    const csv = gerarCsv(
      COLUNAS.map(([t]) => t),
      r.linhas.map((l) => resumida(l, cidades)).map((l) => COLUNAS.map(([, valor]) => valor(l))),
    );
    await exigirAuditoria(db, por, "empresas.exportar", { filtros: filtros.usados, quantidade: r.linhas.length });
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="geomarket-empresas.csv"',
        "cache-control": "private, no-store",
        "x-exportacao-limite-dia": String(LIMITE_EXPORTAR_DIA),
        "x-exportacao-restante-dia": String(Math.max(0, restante - r.linhas.length)),
        ...(r.cursor ? { "x-proximo-cursor": encodeURIComponent(r.cursor) } : {}),
      },
    });
  })

  .get("/api/admin/empresas/:cnpj", async (c) => {
    const l = await empresaDaRota(c);
    const dados = await detalhar(c, l);
    await exigirAuditoria(c.get("db"), await exigirAdmin(c), "empresas.ver", { cnpj: l.cnpj, achou: true });
    return c.json(dados);
  })

  /** `subtipo`: número do tipo, 0 para "nenhum destes" ou null para desfazer a correção. */
  .post("/api/admin/empresas/:cnpj/subtipo", async (c) => {
    const { subtipo } = await c.req.json<{ subtipo?: unknown }>();
    const l = await empresaDaRota(c);
    const db = c.get("db");
    const por = await exigirAdmin(c);
    const de = { cnpj: l.cnpj, subtipo: l.subtipo, confianca: l.subtipo_conf, origem: l.subtipo_origem };
    const trocar = (id: number, conf: number, origem: string) =>
      db.prepare("UPDATE enriquecimento SET subtipo = ?, subtipo_conf = ?, subtipo_origem = ? WHERE cnpj = ?").bind(id, conf, origem, l.cnpj);
    let novo: { subtipo: number; confianca: number; origem: string };
    if (subtipo === null) {
      const r = classificador.classificar({ cnae: l.cnae, fantasia: l.nome });
      novo = { subtipo: r.id, confianca: r.confianca, origem: r.id ? r.origem : "" };
      await gravarComAuditoria(
        db,
        [db.prepare("DELETE FROM subtipo_correcao WHERE cnpj = ?").bind(l.cnpj), trocar(novo.subtipo, novo.confianca, novo.origem)],
        { por, acao: "empresas.subtipo", de, para: { cnpj: l.cnpj, ...novo, desfeita: true } },
      );
    } else {
      if (subtipo !== 0 && !classificador.permitidos(l.cnae).some((s) => s.id === subtipo)) {
        throw new ErroDeUso(400, "Este tipo não combina com a atividade da empresa.");
      }
      novo = { subtipo: Number(subtipo), confianca: 100, origem: "admin" };
      await gravarComAuditoria(
        db,
        [
          db
            .prepare(
              `INSERT INTO subtipo_correcao (cnpj, subtipo, por, em) VALUES (?, ?, ?, ?)
               ON CONFLICT (cnpj) DO UPDATE SET subtipo = excluded.subtipo, por = excluded.por, em = excluded.em`,
            )
            .bind(l.cnpj, novo.subtipo, por, agora()),
          trocar(novo.subtipo, novo.confianca, novo.origem),
        ],
        { por, acao: "empresas.subtipo", de, para: { cnpj: l.cnpj, ...novo } },
      );
    }
    resumos.delete(c.env.DB);
    return c.json({ cnpj: l.cnpj, subtipo: { ...subtipoPublico(novo.subtipo), id: novo.subtipo, confianca: novo.confianca, origem: novo.origem } });
  })

  .post("/api/admin/empresas/:cnpj/reprocessar", async (c) => {
    const l = await empresaDaRota(c);
    const db = c.get("db");
    const por = await exigirAdmin(c);
    const em = agora();
    await gravarComAuditoria(
      db,
      [
        db
          .prepare(
            `INSERT INTO enriquecimento_pedido (cnpj, por, em) VALUES (?, ?, ?)
             ON CONFLICT (cnpj) DO UPDATE SET por = excluded.por, em = excluded.em, atendido_em = NULL`,
          )
          .bind(l.cnpj, por, em),
      ],
      { por, acao: "empresas.reprocessar", de: null, para: { cnpj: l.cnpj } },
    );
    return c.json({ cnpj: l.cnpj, pedido_em: em });
  })

  /** Classifica um nome digitado, sem gravar o nome nem o resultado. */
  .post("/api/admin/subtipo/testar", async (c) => {
    const { nome, cnae, site } = await c.req.json<Record<string, unknown>>();
    const texto = limpo(nome, 160);
    if (!/^\d{7}$/.test(String(cnae))) throw new ErroDeUso(400, "Informe a atividade com sete números.");
    if (texto.length < 2) throw new ErroDeUso(400, "Escreva o nome da empresa.");
    const r = classificador.classificar({ cnae: String(cnae), fantasia: texto, site: limpo(site, 600) || null });
    await exigirAuditoria(c.get("db"), await exigirAdmin(c), "subtipo.testar", { cnae, subtipo: r.id, confianca: r.confianca });
    return c.json({
      ...r,
      nome: subtipoPublico(r.id)?.nome ?? null,
      palavras: classificador.normalizar(texto, String(cnae)),
      candidatos: r.candidatos.map(([id, pontos]) => ({ ...subtipoPublico(id), pontos })),
      aparece_no_filtro: r.confianca >= SUBTIPO_MINIMO_FILTRO,
    });
  })

  .get("/api/admin/execucoes", async (c) => {
    const db = c.get("db");
    const { results } = await db
      .prepare("SELECT id, uf, inicio, fim, estado, resumo_json FROM robo_execucao WHERE inicio < ? ORDER BY inicio DESC LIMIT 100")
      .bind(antesDe(c))
      .all<{ inicio: number; resumo_json: string }>();
    // O que o admin pediu e os robôs ainda vão aplicar.
    const pendencias = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM enriquecimento_pedido WHERE atendido_em IS NULL) AS reprocessar,
                (SELECT COUNT(*) FROM subtipo_correcao) AS correcoes`,
      )
      .first<{ reprocessar: number; correcoes: number }>();
    await exigirAuditoria(db, await exigirAdmin(c), "execucoes.ver", { quantidade: results.length });
    return c.json({
      execucoes: results.map(({ resumo_json, ...x }) => ({ ...x, resumo: lerDados(resumo_json) })),
      pendencias,
      cursor: results.length === 100 ? String(results.at(-1)!.inicio) : null,
    });
  })

  .get("/api/admin/auditoria", async (c) => {
    const db = c.get("db");
    const acao = c.req.query("acao") ?? "";
    if (!/^[a-z._]{0,40}$/.test(acao)) errado("acao");
    const { results } = await db
      .prepare("SELECT id, em, por, acao, de, para FROM admin_auditoria WHERE id < ?1 AND (?2 = '' OR acao = ?2) ORDER BY id DESC LIMIT 100")
      .bind(antesDe(c), acao)
      .all<{ id: number; de: string | null; para: string | null }>();
    await exigirAuditoria(db, await exigirAdmin(c), "auditoria.ver", { acao, quantidade: results.length });
    return c.json({
      registros: results.map((r) => {
        const ler = (v: string | null) => {
          if (!v) return v;
          try { return JSON.parse(v); } catch { return v; }
        };
        return { ...r, de: ler(r.de), para: ler(r.para) };
      }),
      cursor: results.length === 100 ? String(results.at(-1)!.id) : null,
    });
  });
