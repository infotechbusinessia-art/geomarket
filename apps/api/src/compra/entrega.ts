import {
  deBase64,
  descompactar,
  SUBTIPO_MINIMO_FILTRO,
  type Celula,
  type Cidades,
  type Cnae,
  type SubtiposPublicos,
} from "@infotech/core";
import type { Env } from "../ambiente.js";
import { brasil, lerJson } from "../dados/pacote.js";
import { chaveDosDados, lerRegistros, type Registro } from "../dados/registros.js";
import { enriquecidosPorLinha, type EnriquecidoD1 } from "../enriquecimento/d1.js";
import type { BancoMedido } from "../db/medido.js";

/** Blocos cifrados por resposta: cabe no tempo de CPU do plano grátis. O navegador junta as partes. */
const BLOCOS_POR_PARTE = 12;

export type ItemGuardado = { uf: string; linhas: string };
type Coluna = [titulo: string, nivel: number, valor: (r: Registro, extra: Extra, contexto: Contexto) => Celula];
type Contexto = {
  cidades: Map<number, [nome: string, uf: string]>;
  atividades: Map<string, string>;
  subtipos: Map<number, string>;
};

/** Chaves gravadas pelo enriquecimento em `extra`. */
type Extra = {
  [chave: string]: unknown;
  subtipo?: { id: number; c: number; o: string };
  ficha?: {
    cardapio?: { tem?: boolean; url?: string | null; qtd?: number; itens?: Array<{ n: string; p?: number }> };
    preco?: { min: number; mediana: number; max: number; faixa?: string };
  };
};

const PORTES: Record<string, string> = {
  "00": "Não informado",
  "01": "Microempresa",
  "03": "Pequeno porte",
  "05": "Médio ou grande porte",
};
const LOCAL = ["", "Número exato", "Rua", "CEP", "Bairro", "Cidade"];

const daEmpresa =
  (f: (r: Registro) => Celula): Coluna[2] =>
  (r) =>
    r.pn ? null : f(r) || null;
const doExtra =
  (chave: string): Coluna[2] =>
  (_, e) => {
    const v = e[chave];
    return typeof v === "string" || typeof v === "number" ? v : null;
  };

/** O subtipo só é informado a partir da confiança em que ele entra no filtro. */
const comSubtipo =
  (f: (s: { id: number; c: number }, c: Contexto) => Celula): Coluna[2] =>
  (_, e, c) =>
    e.subtipo && e.subtipo.c >= SUBTIPO_MINIMO_FILTRO ? f(e.subtipo, c) : null;
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\u00a0/g, " ");
const itensDoCardapio: Coluna[2] = (_, e) =>
  (e.ficha?.cardapio?.itens ?? []).map((i) => (i.p === undefined ? i.n : `${i.n} (${reais(i.p)})`)).join("; ") || null;
const precosDoCardapio: Coluna[2] = (_, e) => {
  const p = e.ficha?.preco;
  return p ? `${reais(p.min)} a ${reais(p.max)}, mediana ${reais(p.mediana)}${p.faixa ? ` (${p.faixa})` : ""}` : null;
};

const COLUNAS: Coluna[] = [
  ["CNPJ", 0, (r) => (r.pn ? cnpjParcial(r.cnpj) : cnpjFormatado(r.cnpj))],
  ["Razão social", 0, (r) => (r.pn ? "Empresário individual" : r.razao || null)],
  ["Nome fantasia", 0, daEmpresa((r) => r.fantasia)],
  ["Telefone", 0, daEmpresa((r) => telefone(r.fone1))],
  ["Telefone 2", 0, daEmpresa((r) => telefone(r.fone2))],
  ["E-mail", 0, daEmpresa((r) => r.email)],
  ["Contato pode ser do contador", 0, (r) => (r.pn || !(r.foneContador || r.emailContador) ? null : "Sim")],
  ["Atividade", 0, (r, _, c) => c.atividades.get(r.cnae) ?? null],
  ["Tipo de negócio", 0, comSubtipo((s, c) => c.subtipos.get(s.id) ?? null)],
  ["Confiança do tipo", 0, comSubtipo((s) => (s.c >= 80 ? "Alta" : "Média"))],
  ["CNAE", 0, (r) => `${r.cnae.slice(0, 4)}-${r.cnae[4]}/${r.cnae.slice(5)}`],
  ["Endereço", 0, daEmpresa((r) => [r.logradouro, r.numero].filter(Boolean).join(", "))],
  ["Bairro", 0, (r) => r.bairro || null],
  ["Cidade", 0, (r, _, c) => c.cidades.get(r.municipio)?.[0] ?? null],
  ["UF", 0, (r, _, c) => c.cidades.get(r.municipio)?.[1] ?? null],
  ["CEP", 0, daEmpresa((r) => r.cep.replace(/^(\d{5})(\d{3})$/, "$1-$2"))],
  ["Porte", 0, (r) => PORTES[r.porte] ?? "Não informado"],
  ["Abertura", 0, (r) => (r.pn ? r.inicio.slice(0, 4) : r.inicio.replace(/^(\d{4})(\d{2})(\d{2})$/, "$3/$2/$1"))],
  ["Capital social", 0, daEmpresa((r) => Number(r.capital) || null)],
  ["Unidades", 0, (r) => r.unidades],
  ["Matriz ou filial", 0, (r) => (r.matriz ? "Matriz" : "Filial")],
  ["Simples Nacional", 0, (r) => (r.simples ? "Sim" : "Não")],
  ["Latitude", 0, daEmpresa((r) => (r.lat ? Number(r.lat) : null))],
  ["Longitude", 0, daEmpresa((r) => (r.lon ? Number(r.lon) : null))],
  ["Precisão do local", 0, (r) => LOCAL[r.nivel] ?? null],
  ["Setor censitário", 0, (r) => r.setor || null],
  ["Pontuação (0 a 100)", 0, (r) => r.score],
  ["Alerta", 0, doExtra("alerta")],
  ["Site", 1, (r) => r.site || null],
  ["Instagram", 1, doExtra("instagram")],
  ["Facebook", 1, doExtra("facebook")],
  ["WhatsApp no site", 1, doExtra("whatsapp")],
  ["Tecnologia do site", 1, doExtra("tecnologia")],
  ["Horário", 1, doExtra("horario")],
  ["Faixa de preço", 1, doExtra("preco")],
  ["Tipo de cozinha", 2, doExtra("cozinha")],
  ["Cardápio", 2, doExtra("cardapio")],
  ["Link do cardápio", 2, (r, e, c) => e.ficha?.cardapio?.url || doExtra("cardapio_link")(r, e, c)],
  ["Itens do cardápio", 2, itensDoCardapio],
  ["Preços do cardápio", 2, precosDoCardapio],
  ["Produtos citados", 2, doExtra("produtos")],
  ["Insumos prováveis", 2, doExtra("insumos")],
  ["Nota no mapa", 2, doExtra("nota")],
  ["Avaliações no mapa", 2, doExtra("avaliacoes")],
  ["Nota em reclamações", 2, doExtra("reclamacoes")],
  ["Tipo", 0, (r) => (r.pn ? "Empresário individual (sem contato)" : "Empresa")],
];

const cnpjFormatado = (c: string) => `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
const cnpjParcial = (c: string) => `${c.slice(0, 2)}.•••.•••/${c.slice(8, 12)}-••`;
const telefone = (t: string) => (t ? `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}` : null);

export function colunasDe(nivelMaximo: number): string[] {
  return COLUNAS.filter(([, n]) => n <= nivelMaximo).map(([titulo]) => titulo);
}

/** Vale enquanto a instância viver: um deploy com dados novos começa instâncias novas. */
let contexto: Promise<Contexto> | null = null;
function carregarContexto(env: Env): Promise<Contexto> {
  contexto ??= (async () => {
    const [cid, cnae, tipos] = await Promise.all([
      lerJson<Cidades>(env, "cidades"),
      lerJson<Cnae>(env, "cnae"),
      // Pacote anterior ao subtipo não tem a lista.
      lerJson<SubtiposPublicos>(env, "subtipos").catch(() => ({ versao: "", subtipos: [] })),
    ]);
    const cidades = new Map<number, [string, string]>();
    let i = 0;
    for (const [uf, n] of cid.uf) for (const fim = i + n; i < fim; i++) cidades.set(cid.ib[i]!, [cid.nome[i]!, uf]);
    return { cidades, atividades: new Map(cnae.subs), subtipos: new Map(tipos.subtipos.map((s) => [s.id, s.nome])) };
  })().catch((erro) => {
    contexto = null;
    throw erro;
  });
  return contexto;
}

type Fatia = { uf: string; linhas: number[]; niveis: Uint8Array; /** Posição da primeira linha no pedido inteiro. */ inicio: number };

/** Divide o pedido em partes com poucos blocos cada. A divisão depende só do pedido, então é sempre a mesma. */
export function fatiar(itens: ItemGuardado[], niveis: Uint8Array, porBloco: number): Fatia[][] {
  const partes: Fatia[][] = [];
  let parte: Fatia[] = [];
  let blocos = 0;
  let k = 0;
  for (const { uf, linhas: texto } of itens) {
    const linhas = descompactar(texto);
    let inicio = 0;
    let ultimo = -1;
    const fechar = (ate: number) => {
      if (ate > inicio) parte.push({ uf, linhas: linhas.slice(inicio, ate), niveis: niveis.subarray(k + inicio, k + ate), inicio: k + inicio });
      inicio = ate;
    };
    linhas.forEach((l, i) => {
      const b = Math.floor(l / porBloco);
      if (b === ultimo) return;
      if (blocos === BLOCOS_POR_PARTE) {
        fechar(i);
        partes.push(parte);
        parte = [];
        blocos = 0;
      }
      ultimo = b;
      blocos++;
    });
    fechar(linhas.length);
    k += linhas.length;
  }
  if (parte.length) partes.push(parte);
  return partes;
}

export async function entregarParte(
  env: Env,
  p: { versao: string; itens_json: string; niveis: string; etiquetas: string },
  numero: number,
  fora: ReadonlySet<number>,
  db?: BancoMedido,
): Promise<{ partes: number; colunas: string[]; empresas: Celula[][]; etiquetas: number[] } | null> {
  const niveis = deBase64(p.niveis);
  const marcas = new DataView(deBase64(p.etiquetas).buffer);
  const { linhas_por_bloco } = await brasil(env);
  const partes = fatiar(JSON.parse(p.itens_json) as ItemGuardado[], niveis, linhas_por_bloco);
  const parte = partes[numero];
  if (!parte) return null;
  const maximo = niveis.reduce((a, b) => Math.max(a, b), 0);
  const colunas = COLUNAS.filter(([, n]) => n <= maximo);
  const ctx = await carregarContexto(env);
  const { etiqueta } = fora.size ? await chaveDosDados(env) : { etiqueta: () => -1 };
  const empresas: Celula[][] = [];
  // Na mesma ordem de `empresas`: é com elas que o comprador marca a situação de cada uma.
  const etiquetas: number[] = [];
  for (const f of parte) {
    const registros = await lerRegistros(env, p.versao, f.uf, f.linhas);
    // Site, cardápio e nota achados pelos robôs depois da montagem da base: vêm do D1 quando o pacote não os tem.
    const doRobo = db ? await enriquecidosPorLinha(db, p.versao, f.uf, f.linhas) : new Map<number, EnriquecidoD1>();
    registros.forEach((r, i) => {
      if (fora.has(etiqueta(r.cnpj))) return;
      let extra = r.extra ? (JSON.parse(r.extra) as Extra) : {};
      const robo = r.pn ? undefined : doRobo.get(f.linhas[i]!);
      if (robo) {
        if (!r.site && robo.site) r.site = robo.site;
        extra = { ...extra };
        const ficha = { ...((extra as Record<string, unknown>).ficha as Record<string, unknown> | undefined) };
        if (robo.cardapio_url && !(ficha.cardapio as { url?: string } | undefined)?.url) {
          ficha.cardapio = { ...((ficha.cardapio as object) ?? {}), url: robo.cardapio_url };
        }
        (extra as Record<string, unknown>).ficha = ficha;
        if ((extra as Record<string, unknown>).nota == null && robo.nota != null) {
          (extra as Record<string, unknown>).nota = robo.nota;
          if (robo.avaliacoes != null) (extra as Record<string, unknown>).avaliacoes = robo.avaliacoes;
        }
      }
      etiquetas.push(marcas.getUint32((f.inicio + i) * 4, true));
      empresas.push(colunas.map(([, n, valor]) => (n <= f.niveis[i]! ? valor(r, extra, ctx) : null)));
    });
  }
  return { partes: partes.length, colunas: colunas.map(([titulo]) => titulo), empresas, etiquetas };
}
