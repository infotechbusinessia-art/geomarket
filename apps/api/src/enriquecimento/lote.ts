import { cleanCnpj, semCpf, validateCnpj } from "@infotech/core";
import { ErroDeUso } from "../ambiente.js";
import type { BancoMedido } from "../db/medido.js";
import { classificador, versaoDoDicionario } from "../subtipos.js";
import { agora } from "../visitante.js";

export const MAX_POR_LOTE = 50;
export const MAX_LOTE_BYTES = 200_000;
const MAX_DADOS = 6_000;
/** Acima disto saem as mais antigas. O arquivo cifrado dos robôs continua completo. */
export const MAX_EMPRESAS = 150_000;

export const FRENTES = ["A", "B", "C", "D"] as const;
export type Frente = (typeof FRENTES)[number];
export const ESTADOS = ["achou", "nao_achou", "pendente", "erro", "bloqueada"] as const;
const ORIGENS = ["fantasia", "razao", "cnae", "site", "ia"];

/** O que cada frente pode guardar. Telefone, e-mail e WhatsApp não entram no D1. */
const CAMPOS: Record<Frente, readonly string[]> = {
  A: ["sancao", "divida", "listas"],
  B: ["instagram", "facebook", "link_bio", "cardapio_link", "horario", "tecnologia"],
  C: ["resumo", "cozinha", "horario", "diferenciais", "cardapio", "preco", "origem", "instagram", "facebook", "link_bio", "cardapio_link"],
  D: ["nota", "avaliacoes", "nota_ra", "nota_fonte", "nota_data", "fechado_permanente", "cardapio_link", "instagram"],
};

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const FONE = /(?:\+?55[\s.-]*)?\(?\b\d{2}\)?[\s.-]*9?\d{4}[\s.-]?\d{4}(?!\d|,\d)/g;

/** Texto de fora, sem CPF, contato nem marcação. */
export function limpo(v: unknown, tamanho: number): string {
  return semCpf(String(v ?? ""))
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(EMAIL, " ")
    .replace(FONE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, tamanho);
}

/** Só http e https, sem usuário e senha no endereço. Qualquer outra coisa some. */
export function endereco(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && u.hostname.includes(".") ? u.href : null;
  } catch {
    return null;
  }
}

function valorLimpo(v: unknown, fundo = 0): unknown {
  if (typeof v === "string") return /^https?:\/\//i.test(v) ? (endereco(v) ?? undefined) : limpo(v, 400) || undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (v === null || typeof v !== "object" || fundo > 3) return undefined;
  if (Array.isArray(v)) return v.slice(0, 40).map((x) => valorLimpo(x, fundo + 1)).filter((x) => x !== undefined);
  return Object.fromEntries(
    Object.entries(v)
      .slice(0, 30)
      .map(([k, x]) => [limpo(k, 40), valorLimpo(x, fundo + 1)] as const)
      .filter(([k, x]) => k && x !== undefined),
  );
}

type Dados = Record<string, unknown> & { cardapio?: { itens?: unknown[] } };

function dadosDa(frente: Frente, bruto: unknown): string | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const d = valorLimpo(Object.fromEntries(Object.entries(bruto).filter(([k]) => CAMPOS[frente].includes(k)))) as Dados;
  if (!Object.keys(d).length) return null;
  let texto = JSON.stringify(d);
  const itens = d.cardapio?.itens;
  while (texto.length > MAX_DADOS && Array.isArray(itens) && itens.length) {
    itens.splice(Math.floor(itens.length / 2));
    texto = JSON.stringify(d);
  }
  return texto.length > MAX_DADOS ? null : texto;
}

/** Nome como o admin procura: sem acento, em maiúsculas e sem pontuação. */
export const paraBusca = (nome: string) =>
  nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

const inteiro = (v: unknown, ate: number) => Math.min(ate, Math.max(0, Math.floor(Number(v)) || 0));
const sim = (v: unknown) => (v === true ? 1 : v === false ? 0 : null);
type Objeto = Record<string, unknown>;
const objeto = (v: unknown): Objeto => (v && typeof v === "object" && !Array.isArray(v) ? (v as Objeto) : {});

type LinhaFrente = { cnpj: string; frente: Frente; estado: string; fonte: string; url: string | null; dados: string | null; motivo: string; em: number };
type LinhaEmpresa = Record<string, string | number | null>;
export type Recusa = { cnpj: string; motivo: string };

function lerEmpresa(e: Objeto, versao: string, ate: number): { empresa: LinhaEmpresa; frentes: LinhaFrente[] } | string {
  const cnpj = cleanCnpj(String(e.cnpj ?? ""));
  if (!validateCnpj(cnpj)) return "cnpj_invalido";
  // Precisa vir dito que não é: na dúvida, a empresa não entra.
  if (e.pn !== false) return "pessoa_natural";
  if (String(e.natureza ?? "") === "2135" || String(e.natureza_juridica ?? "") === "2135") return "pessoa_natural";
  if (e.mei !== undefined && e.mei !== false) return "mei";
  const linha = Number(e.linha);
  const municipio = Number(e.municipio);
  if (!Number.isSafeInteger(linha) || linha < 0) return "linha_invalida";
  if (!/^[A-Z]{2}$/.test(String(e.uf)) || !Number.isSafeInteger(municipio) || municipio < 0) return "lugar_invalido";
  if (!/^\d{7}$/.test(String(e.cnae))) return "atividade_invalida";
  const nome = limpo(e.nome, 120);

  const frentes: LinhaFrente[] = [];
  for (const [i, f] of (Array.isArray(e.frentes) ? e.frentes : []).map(objeto).entries()) {
    const frente = f.frente as Frente;
    const em = Math.min(ate, inteiro(f.em, Number.MAX_SAFE_INTEGER));
    if (i >= FRENTES.length || !FRENTES.includes(frente) || !ESTADOS.includes(f.estado as (typeof ESTADOS)[number]) || !em) return "frente_invalida";
    if (frentes.some((x) => x.frente === frente)) return "frente_invalida";
    frentes.push({
      cnpj,
      frente,
      estado: String(f.estado),
      fonte: limpo(f.fonte, 60),
      url: endereco(f.url),
      dados: dadosDa(frente, f.dados),
      motivo: limpo(f.motivo, 160),
      em,
    });
  }
  if (!frentes.length) return "sem_frentes";

  const t = objeto(e.subtipo);
  const valido = classificador.permitidos(String(e.cnae)).some((s) => s.id === t.id) && ORIGENS.includes(String(t.origem));
  const verificadas = frentes.filter((f) => f.estado === "achou" || f.estado === "nao_achou");
  const nota = Number(e.nota);
  return {
    frentes,
    empresa: {
      cnpj,
      versao,
      linha,
      uf: String(e.uf),
      municipio,
      cnae: String(e.cnae),
      nome,
      nome_busca: paraBusca(nome),
      subtipo: valido ? Number(t.id) : 0,
      subtipo_conf: valido ? inteiro(t.conf, 99) : 0,
      subtipo_origem: valido ? String(t.origem) : "",
      subtipo_versao: versaoDoDicionario,
      site: endereco(e.site),
      cardapio_url: endereco(e.cardapio_url),
      cardapio_itens: inteiro(e.cardapio_itens, 1000),
      preco_faixa: inteiro(e.preco_faixa, 4),
      nota: e.nota != null && nota > 0 && nota <= 5 ? nota : null,
      avaliacoes: e.avaliacoes == null ? null : inteiro(e.avaliacoes, 10_000_000),
      // Sem verificação fica nulo: "não verificado" nunca vira "sem sanção".
      sancao: verificadas.some((f) => f.frente === "A") ? sim(e.sancao) : null,
      divida: verificadas.some((f) => f.frente === "A") ? sim(e.divida) : null,
      frentes_ok: verificadas.reduce((s, f) => s | (1 << FRENTES.indexOf(f.frente)), 0),
      atualizado_em: Math.max(...frentes.map((f) => f.em)),
    },
  };
}

const COLUNAS = [
  "cnpj", "versao", "linha", "uf", "municipio", "cnae", "nome", "nome_busca", "subtipo", "subtipo_conf", "subtipo_origem", "subtipo_versao",
  "site", "cardapio_url", "cardapio_itens", "preco_faixa", "nota", "avaliacoes", "sancao", "divida", "frentes_ok", "atualizado_em",
]; // prettier-ignore
/** A correção do admin vence o que o robô mandar. */
const CORRIGIDAS: Record<string, string> = {
  subtipo: "COALESCE(k.subtipo, j.value ->> 'subtipo')",
  subtipo_conf: "CASE WHEN k.cnpj IS NULL THEN j.value ->> 'subtipo_conf' ELSE 100 END",
  subtipo_origem: "CASE WHEN k.cnpj IS NULL THEN j.value ->> 'subtipo_origem' ELSE 'admin' END",
};
/** Casos em que o valor que já estava no banco conta. O resto é trocado pelo novo. */
const NA_TROCA: Record<string, string> = {
  // A posição da empresa só muda junto com o mês da base.
  linha: "CASE WHEN excluded.versao >= versao THEN excluded.linha ELSE linha END",
  versao: "MAX(excluded.versao, versao)",
  sancao: "COALESCE(excluded.sancao, sancao)",
  divida: "COALESCE(excluded.divida, divida)",
  frentes_ok: "frentes_ok | excluded.frentes_ok",
};

const GRAVAR_EMPRESAS = `INSERT INTO enriquecimento (${COLUNAS.join(", ")})
  SELECT ${COLUNAS.map((c) => CORRIGIDAS[c] ?? `j.value ->> '${c}'`).join(", ")}
    FROM json_each(?1) j LEFT JOIN subtipo_correcao k ON k.cnpj = j.value ->> 'cnpj' WHERE true
  ON CONFLICT (cnpj) DO UPDATE SET ${COLUNAS.slice(1).map((c) => `${c} = ${NA_TROCA[c] ?? `excluded.${c}`}`).join(", ")}
  WHERE excluded.atualizado_em >= enriquecimento.atualizado_em`;

const GRAVAR_FRENTES = `INSERT INTO enriquecimento_frente (cnpj, frente, estado, fonte, fonte_url, dados_json, motivo, em)
  SELECT value ->> 'cnpj', value ->> 'frente', value ->> 'estado', value ->> 'fonte', value ->> 'url', value ->> 'dados', value ->> 'motivo', value ->> 'em'
    FROM json_each(?1) WHERE true
  ON CONFLICT (cnpj, frente) DO UPDATE SET estado = excluded.estado, fonte = excluded.fonte, fonte_url = excluded.fonte_url,
    dados_json = excluded.dados_json, motivo = excluded.motivo, em = excluded.em
  WHERE excluded.em >= enriquecimento_frente.em AND (excluded.em > enriquecimento_frente.em OR excluded.estado <> estado
    OR excluded.dados_json IS NOT dados_json OR excluded.fonte_url IS NOT fonte_url)`;

/** O pedido do admin está atendido quando chega um resultado mais novo que ele. */
const ATENDER = `UPDATE enriquecimento_pedido SET atendido_em = ?2
  WHERE atendido_em IS NULL AND EXISTS (
    SELECT 1 FROM json_each(?1) j WHERE j.value ->> 'cnpj' = enriquecimento_pedido.cnpj AND j.value ->> 'atualizado_em' >= enriquecimento_pedido.em)`;

export async function gravarLote(db: BancoMedido, corpo: unknown): Promise<{ gravadas: number; recusadas: Recusa[] }> {
  const { versao, empresas } = objeto(corpo);
  if (!/^\d{4}-\d{2}$/.test(String(versao))) throw new ErroDeUso(400, "Mês da base inválido.");
  if (!Array.isArray(empresas) || !empresas.length || empresas.length > MAX_POR_LOTE) {
    throw new ErroDeUso(400, `Envie de 1 a ${MAX_POR_LOTE} empresas por lote.`);
  }
  const ate = agora();
  const recusadas: Recusa[] = [];
  const aceitas = new Map<string, { empresa: LinhaEmpresa; frentes: LinhaFrente[] }>();
  for (const bruta of empresas) {
    const lida = lerEmpresa(objeto(bruta), String(versao), ate);
    if (typeof lida === "string") recusadas.push({ cnpj: cleanCnpj(String(objeto(bruta).cnpj ?? "")).slice(0, 14), motivo: lida });
    else aceitas.set(String(lida.empresa.cnpj), lida);
  }
  if (aceitas.size) {
    const { results } = await db
      .prepare("SELECT cnpj FROM optout WHERE cnpj IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify([...aceitas.keys()]))
      .all<{ cnpj: string }>();
    for (const { cnpj } of results) {
      aceitas.delete(cnpj);
      recusadas.push({ cnpj, motivo: "pediu_remocao" });
    }
  }
  if (aceitas.size) {
    const lista = [...aceitas.values()];
    const linhas = JSON.stringify(lista.map((x) => x.empresa));
    await db.batch([
      db.prepare(GRAVAR_EMPRESAS).bind(linhas),
      db.prepare(GRAVAR_FRENTES).bind(JSON.stringify(lista.flatMap((x) => x.frentes))),
      db.prepare(ATENDER).bind(linhas, ate),
    ]);
  }
  return { gravadas: aceitas.size, recusadas };
}

export async function gravarExecucao(db: BancoMedido, corpo: unknown): Promise<void> {
  const e = objeto(corpo);
  const id = String(e.id ?? "");
  const uf = String(e.uf ?? "");
  const estado = String(e.estado ?? "");
  if (!/^[\w.-]{1,40}$/.test(id) || !/^([A-Z]{2})?$/.test(uf) || !["rodando", "ok", "parcial", "erro"].includes(estado)) {
    throw new ErroDeUso(400, "Execução inválida.");
  }
  const ts = agora();
  const resumo = JSON.stringify(valorLimpo(objeto(e.resumo)));
  await db
    .prepare(
      `INSERT INTO robo_execucao (id, uf, inicio, fim, estado, resumo_json) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id, uf) DO UPDATE SET fim = excluded.fim, estado = excluded.estado, resumo_json = excluded.resumo_json`,
    )
    .bind(id, uf, Math.min(ts, inteiro(e.inicio, ts) || ts), estado === "rodando" ? null : ts, estado, resumo.length > 8_000 ? "{}" : resumo)
    .all();
  // Uma vez por execução, no passo que junta as UFs.
  if (!uf && estado !== "rodando") await limparExcesso(db);
}

const TABELAS = ["enriquecimento_frente", "enriquecimento"] as const;

export async function limparExcesso(db: BancoMedido, maximo = MAX_EMPRESAS): Promise<void> {
  const { results } = await db
    .prepare("SELECT cnpj FROM enriquecimento ORDER BY atualizado_em DESC, cnpj LIMIT 500 OFFSET ?")
    .bind(maximo)
    .all<{ cnpj: string }>();
  if (!results.length) return;
  const lista = JSON.stringify(results.map((r) => r.cnpj));
  await db.batch(TABELAS.map((t) => db.prepare(`DELETE FROM ${t} WHERE cnpj IN (SELECT value FROM json_each(?))`).bind(lista)));
}

/** O que o admin pediu e os robôs ainda precisam aplicar. */
export async function pendencias(db: BancoMedido) {
  const [correcoes, pedidos] = await db.batch([
    db.prepare("SELECT cnpj, subtipo FROM subtipo_correcao ORDER BY em DESC LIMIT 5000"),
    db.prepare(
      `SELECT p.cnpj, e.uf FROM enriquecimento_pedido p JOIN enriquecimento e USING (cnpj)
        WHERE p.atendido_em IS NULL ORDER BY p.em LIMIT 500`,
    ),
  ]);
  return { correcoes: correcoes!.results, pedidos: pedidos!.results };
}

/** Pedido de remoção: não sobra nada do que foi colhido sobre a empresa. */
export const apagarEmpresa = (db: BancoMedido, cnpj: string) =>
  [...TABELAS, "subtipo_correcao", "enriquecimento_pedido"].map((t) => db.prepare(`DELETE FROM ${t} WHERE cnpj = ?`).bind(cnpj));
