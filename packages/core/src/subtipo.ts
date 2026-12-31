/**
 * Subtipo do negócio a partir do CNAE, do nome e do site. Mesmo método de `src/geomarket/subtipo.py`;
 * `fixtures/subtipos/vetores.json` prende os dois ao mesmo resultado. As regras vêm de fora
 * (`data/ref/subtipos.json`), para que o site do comprador não precise carregá-las.
 */

export interface RegraSubtipo {
  peso: number;
  termos: string[];
  exceto?: string[];
}
export interface Subtipo {
  id: number;
  chave: string;
  nome: string;
  grupo: string;
  /** CNAE que já define o subtipo → confiança (90 exato, 65 genérico). */
  cnaes: Record<string, number>;
  tipicos?: string[];
  so_em?: string[];
  dentro_de?: number;
  regras: RegraSubtipo[];
}
export interface GrupoSubtipo {
  chave: string;
  nome: string;
  cnaes: string[];
  abreviacoes?: Record<string, string>;
}
export interface DicionarioSubtipos {
  versao: string;
  campos: Record<string, number>;
  sufixos: string[];
  abreviacoes: Record<string, string>;
  descartes: string[];
  grupos: GrupoSubtipo[];
  subtipos: Subtipo[];
}
export interface EvidenciaSubtipo {
  campo: string;
  termo: string;
  pontos: number;
}
export interface ResultadoSubtipo {
  id: number;
  chave: string;
  confianca: number;
  /** fantasia | site | razao | cnae | ia | admin | nenhuma */
  origem: string;
  ambiguo: boolean;
  evidencias: EvidenciaSubtipo[];
  candidatos: [number, number][];
}
export interface EntradaSubtipo {
  cnae: string;
  fantasia?: string | null;
  razao?: string | null;
  site?: string | null;
  /** pj; pn (empresário individual: só o CNAE conta); mei (nunca é classificado). */
  tipo?: "pj" | "pn" | "mei";
}

/** Abaixo disso o subtipo não aparece para o comprador. */
export const SUBTIPO_MINIMO_FILTRO = 60;
const ALTA = 80;
const AMBIGUO = 59;

type Palavra = [texto: string, prefixo: boolean];
interface Item {
  id: number;
  peso: number;
  termo: string;
  palavras: Palavra[];
  exceto: Palavra[][];
}
interface Regras {
  abrev: Map<string, string>;
  exatas: Map<string, Item[]>;
  prefixos: Map<string, Item[]>;
  tamanhos: number[];
  define: [number, number][];
  tipicos: Set<number>;
  ids: number[];
}

/** Aceita também com espaços. O que vem depois só é espiado, para pegar dois CPFs seguidos. */
export function semCpf(texto: string | null | undefined): string {
  return (texto ?? "").replace(/(^|[^0-9])[0-9]{3}[. ]?[0-9]{3}[. ]?[0-9]{3}[- ]?[0-9]{2}(?=$|[^0-9])/g, "$1 ");
}

const igual = (p: string, t: string) => p === t || p === t + "S" || p === t + "ES";
const casa = (ps: string[], i: number, termo: Palavra[]) =>
  i + termo.length <= ps.length && termo.every(([t, prefixo], j) => (prefixo ? ps[i + j]!.startsWith(t) : igual(ps[i + j]!, t)));
const tem = (ps: string[], termo: Palavra[]) => ps.some((_, i) => casa(ps, i, termo));
const vazio = (): ResultadoSubtipo => ({ id: 0, chave: "", confianca: 0, origem: "nenhuma", ambiguo: false, evidencias: [], candidatos: [] });

export function criarClassificador(dic: DicionarioSubtipos) {
  const descartes = new Set(dic.descartes);
  const sufixos = dic.sufixos.map((s) => s.split(" ")).sort((a, b) => b.length - a.length);
  const porId = new Map(dic.subtipos.map((s) => [s.id, s]));
  const abrevGeral = new Map(Object.entries(dic.abreviacoes));
  const cnaes = new Map<string, Regras>();

  const termoEmPalavras = (termo: string, abrev: Map<string, string>): Palavra[] =>
    termo
      .split(" ")
      .map((p): Palavra => (p.endsWith("*") ? [p.slice(0, -1), true] : [abrev.get(p) ?? p, false]))
      .filter(([p]) => !descartes.has(p));

  function montar(cnae: string): Regras {
    const grupos = dic.grupos.filter((g) => g.cnaes.includes(cnae));
    const abrev = new Map(abrevGeral);
    for (const g of grupos) for (const [k, v] of Object.entries(g.abreviacoes ?? {})) abrev.set(k, v);
    const nomes = new Set(grupos.map((g) => g.chave));
    const subs = dic.subtipos.filter((s) => nomes.has(s.grupo) && (s.so_em ?? [cnae]).includes(cnae));
    const exatas = new Map<string, Item[]>();
    const prefixos = new Map<string, Item[]>();
    const por = (m: Map<string, Item[]>, k: string, i: Item) => void (m.get(k)?.push(i) ?? m.set(k, [i]));
    for (const s of subs)
      for (const r of s.regras) {
        const exceto = (r.exceto ?? []).map((t) => termoEmPalavras(t, abrev));
        for (const termo of r.termos) {
          const palavras = termoEmPalavras(termo, abrev);
          const [p, prefixo] = palavras[0]!;
          const item: Item = { id: s.id, peso: r.peso, termo, palavras, exceto };
          if (prefixo) por(prefixos, p, item);
          else for (const v of [p, p + "S", p + "ES"]) por(exatas, v, item);
        }
      }
    return {
      abrev,
      exatas,
      prefixos,
      tamanhos: [...new Set([...prefixos.keys()].map((p) => p.length))].sort((a, b) => a - b),
      define: subs.filter((s) => cnae in s.cnaes).map((s) => [s.id, s.cnaes[cnae]!]),
      tipicos: new Set(subs.filter((s) => cnae in s.cnaes || s.tipicos?.includes(cnae)).map((s) => s.id)),
      ids: subs.map((s) => s.id),
    };
  }

  /** Montado na primeira consulta de cada atividade: o Worker só paga pelo que usa. */
  function regrasDe(cnae: string): Regras | null {
    let r = cnaes.get(cnae);
    if (!r) {
      if (!dic.grupos.some((g) => g.cnaes.includes(cnae))) return null;
      cnaes.set(cnae, (r = montar(cnae)));
    }
    return r;
  }

  function normalizar(texto: string | null | undefined, cnae = ""): string[] {
    const t = semCpf(texto).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/&/g, " E ");
    let p = t.split(/[^A-Z0-9]+/).filter(Boolean);
    for (;;) {
      const s = sufixos.find((x) => p.length >= x.length && x.every((w, i) => p[p.length - x.length + i] === w));
      if (!s) break;
      p = p.slice(0, -s.length);
    }
    const abrev = regrasDe(cnae)?.abrev ?? abrevGeral;
    return p.map((x) => abrev.get(x) ?? x).filter((x) => !descartes.has(x));
  }

  /** Por subtipo, o termo de maior peso neste campo; no empate, o que vem primeiro no dicionário. */
  function achados(r: Regras, ps: string[]) {
    const out = new Map<number, [number, string]>();
    ps.forEach((p, i) => {
      const itens = [...(r.exatas.get(p) ?? [])];
      for (const n of r.tamanhos) if (p.length >= n) itens.push(...(r.prefixos.get(p.slice(0, n)) ?? []));
      for (const x of itens) {
        if ((out.get(x.id)?.[0] ?? 0) >= x.peso) continue;
        if (casa(ps, i, x.palavras) && !x.exceto.some((e) => tem(ps, e))) out.set(x.id, [x.peso, x.termo]);
      }
    });
    return out;
  }

  function classificar(e: EntradaSubtipo): ResultadoSubtipo {
    const r = regrasDe(e.cnae);
    if (!r || e.tipo === "mei") return vazio();
    const pontos = new Map<number, number>();
    const evid = new Map<number, EvidenciaSubtipo[]>();
    const anotar = (id: number, x: EvidenciaSubtipo) => void (evid.get(id)?.push(x) ?? evid.set(id, [x]));
    if (e.tipo !== "pn")
      for (const campo of ["fantasia", "site", "razao"] as const) {
        const texto = e[campo];
        if (!texto) continue;
        for (const [id, [peso, termo]] of achados(r, normalizar(texto, e.cnae)))
          anotar(id, { campo, termo, pontos: Math.floor((peso * dic.campos[campo]! + 50) / 100) });
      }
    for (const [id, es] of evid)
      pontos.set(id, Math.min(99, Math.max(...es.map((x) => x.pontos)) + (es.length > 1 ? 10 : 0) + (r.tipicos.has(id) ? 5 : 0)));
    const nomes = [...pontos];
    for (const [id, conf] of r.define) {
      // Atividade genérica cede ao nome; atividade exata só cede a um tipo mais específico dela mesma.
      if (conf < ALTA && nomes.some(([s, n]) => s !== id && n >= SUBTIPO_MINIMO_FILTRO)) continue;
      if (nomes.some(([s, n]) => n >= ALTA && porId.get(s)!.dentro_de === id)) continue;
      anotar(id, { campo: "cnae", termo: e.cnae, pontos: conf });
      pontos.set(id, Math.max(pontos.get(id) ?? 0, conf));
    }
    const ordem = [...pontos].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (!ordem.length) return vazio();
    const [id, n] = ordem[0]!;
    const ambiguo = ordem.length > 1 && n - ordem[1]![1] < 15;
    const evidencias = evid.get(id)!;
    const melhor = evidencias.reduce((a, b) => (b.pontos > a.pontos ? b : a));
    return {
      id,
      chave: porId.get(id)!.chave,
      confianca: ambiguo ? Math.min(n, AMBIGUO) : n,
      origem: melhor.campo,
      ambiguo,
      evidencias,
      candidatos: ordem.slice(0, 3),
    };
  }

  /** Subtipos citados num texto livre ("pizzarias em Campinas"), do mais forte ao mais fraco. */
  function citados(texto: string): Subtipo[] {
    const ps = normalizar(texto);
    const pesos = dic.subtipos.map((s): [Subtipo, number] => [
      s,
      Math.max(0, ...s.regras.filter((r) => r.peso >= 85 && r.termos.some((t) => tem(ps, termoEmPalavras(t, abrevGeral)))).map((r) => r.peso)),
    ]);
    return pesos.filter(([, n]) => n > 0).map(([s]) => s);
  }

  return {
    versao: dic.versao,
    subtipos: dic.subtipos,
    grupos: dic.grupos,
    porId: (id: number) => porId.get(id) ?? null,
    permitidos: (cnae: string) => (regrasDe(cnae)?.ids ?? []).map((i) => porId.get(i)!),
    normalizar,
    classificar,
    citados,
  };
}
export type Classificador = ReturnType<typeof criarClassificador>;
