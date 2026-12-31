import type { Categoria, Cnae, SubtipoPublico } from "@infotech/core";
import type { Area, Ponto } from "./area";

export type Contato = "" | "algum" | "telefone" | "celular" | "email";
export type Idade = "" | "1m" | "3m" | "12m" | "1a5" | "5mais";

/** Tudo o que define uma busca. Cabe no endereço da página, então pode ser salva e compartilhada. */
export type Consulta = {
  uf: string;
  cidade: number | null;
  area: Area;
  /** Categoria de produto que o cliente vende: dela saem os compradores, o consumo e os concorrentes. */
  vendo: string | null;
  /** Divisões (2 dígitos) ou subclasses (7) escolhidas. Vazio: compradores da categoria, ou todas. */
  setores: string[];
  /** Pediu todos os setores mesmo tendo dito o que vende. */
  todos: boolean;
  /** Tipos de negócio ("pizzaria"), pela chave da lista pública. Vazio: qualquer um. */
  sub: string[];
  contato: Contato;
  porte: number[];
  idade: Idade;
  site: boolean;
  reputacao: boolean;
  semSancao: boolean;
  cardapio: boolean;
  /** Deixa de fora quem tem telefone ou e-mail que parece ser do contador. */
  semContador: boolean;
  /** Incluir empresários individuais (pessoa natural, sem contato). */
  ei: boolean;
};

export const UF_INICIAL = "SP";
/** Uma volta grande demais no mapa não cabe no endereço nem ajuda a conta. */
export const MAX_VERTICES = 40;

const CONTATOS = new Set(["", "algum", "telefone", "celular", "email"]);
const IDADES = new Set(["", "1m", "3m", "12m", "1a5", "5mais"]);
/** Mais tipos que isto é o mesmo que escolher o setor. */
export const MAX_TIPOS = 30;
const grau = (n: number) => Number(n.toFixed(5));
const inteiros = (t: string | null) =>
  (t ?? "")
    .split(".")
    .filter((x) => /^\d+$/.test(x))
    .map(Number);

function lerPontos(t: string | null): Ponto[] {
  return (t ?? "")
    .split("_")
    .map((p) => p.split(",").map(Number))
    .filter((p): p is Ponto => p.length === 2 && p.every(Number.isFinite))
    .slice(0, MAX_VERTICES);
}

function lerArea(p: URLSearchParams, cidade: number | null): Area {
  const raio = (p.get("raio") ?? "").split(",").map(Number);
  if (raio.length === 3 && raio.every(Number.isFinite) && raio[2]! > 0) {
    return { tipo: "raio", centro: [raio[0]!, raio[1]!], km: Math.min(100, raio[2]!) };
  }
  const pontos = lerPontos(p.get("desenho"));
  if (pontos.length >= 3) return { tipo: "poligono", pontos };
  if (cidade !== null) {
    const bi = inteiros(p.get("bairros"));
    if (bi.length) return { tipo: "bairros", bi };
    const si = inteiros(p.get("st"));
    if (si.length) return { tipo: "setores", si };
  }
  return { tipo: "tudo" };
}

export function lerConsulta(p: URLSearchParams): Consulta {
  const cidade = /^\d{7}$/.test(p.get("cidade") ?? "") ? Number(p.get("cidade")) : null;
  const contato = p.get("contato") ?? "";
  const idade = p.get("idade") ?? "";
  return {
    uf: (p.get("uf") ?? UF_INICIAL).toUpperCase(),
    cidade,
    area: lerArea(p, cidade),
    vendo: p.get("vendo") || null,
    setores: (p.get("setor") ?? "").split(",").filter((s) => /^(\d{2}|\d{7})$/.test(s)),
    todos: p.get("setor") === "todos",
    sub: [...new Set((p.get("sub") ?? "").split(".").filter((s) => /^[a-z0-9_]{2,40}$/.test(s)))].slice(0, MAX_TIPOS),
    contato: (CONTATOS.has(contato) ? contato : "") as Contato,
    porte: inteiros(p.get("porte")).filter((x) => x <= 3),
    idade: (IDADES.has(idade) ? idade : "") as Idade,
    site: p.get("site") === "1",
    reputacao: p.get("nota") === "1",
    semSancao: p.get("limpa") === "1",
    cardapio: p.get("cardapio") === "1",
    semContador: p.get("proprio") === "1",
    ei: p.get("ei") === "1",
  };
}

export function escreverConsulta(c: Consulta): URLSearchParams {
  const p = new URLSearchParams();
  const por = (k: string, v: string | false | null) => {
    if (v) p.set(k, v);
  };
  p.set("uf", c.uf);
  por("cidade", c.cidade === null ? null : String(c.cidade));
  por("vendo", c.vendo);
  por("setor", c.todos ? "todos" : c.setores.join(","));
  por("sub", c.sub.join("."));
  const { area } = c;
  if (area.tipo === "raio") p.set("raio", [...area.centro.map(grau), grau(area.km)].join(","));
  if (area.tipo === "poligono") p.set("desenho", area.pontos.map((x) => x.map(grau).join(",")).join("_"));
  if (area.tipo === "bairros") p.set("bairros", area.bi.join("."));
  if (area.tipo === "setores") p.set("st", area.si.join("."));
  por("contato", c.contato);
  por("porte", c.porte.join("."));
  por("idade", c.idade);
  por("site", c.site && "1");
  por("nota", c.reputacao && "1");
  por("limpa", c.semSancao && "1");
  por("cardapio", c.cardapio && "1");
  por("proprio", c.semContador && "1");
  por("ei", c.ei && "1");
  return p;
}

export const LIGA_E_DESLIGA = ["site", "reputacao", "semSancao", "cardapio", "semContador", "ei"] as const;

/** Todos os filtros desligados. O lugar, o setor e o produto continuam. */
export const SEM_FILTROS = {
  sub: [],
  contato: "",
  porte: [],
  idade: "",
  site: false,
  reputacao: false,
  semSancao: false,
  cardapio: false,
  semContador: false,
  ei: false,
} satisfies Partial<Consulta>;

/** Quantos filtros além de lugar e setor estão ligados. */
export function filtrosLigados(c: Consulta): number {
  return [c.sub.length, c.contato, c.porte.length, c.idade, ...LIGA_E_DESLIGA.map((k) => c[k])].filter(Boolean).length;
}

export type Alvo = {
  /** Posição da subclasse na lista da Receita usada nos arquivos → 1 se interessa. */
  subs: Uint8Array;
  /** Divisões que precisam ser baixadas; vazio quando são todas. */
  divisoes: Set<number>;
  todas: boolean;
  /** Subtipo da linha → 1 se interessa. Nulo quando a busca não filtra por tipo. */
  tipos: Uint8Array | null;
};

export function alvoDe(codigos: readonly string[], cnae: Cnae): Alvo {
  const subs = new Uint8Array(cnae.subs.length);
  if (!codigos.length) return { subs: subs.fill(1), divisoes: new Set(), todas: true, tipos: null };
  const divisoes = new Set<number>();
  const exatos = new Set(codigos);
  cnae.subs.forEach(([codigo], i) => {
    if (!exatos.has(codigo) && !exatos.has(codigo.slice(0, 2))) return;
    subs[i] = 1;
    divisoes.add(Number(codigo.slice(0, 2)));
  });
  return { subs, divisoes, todas: false, tipos: null };
}

/**
 * Restringe o alvo aos tipos pedidos. Baixa só as divisões em que eles existem.
 * Tipo que a base não conhece não vale por "qualquer um": a busca volta vazia.
 */
export function comTipos(alvo: Alvo, chaves: readonly string[], lista: readonly SubtipoPublico[], cnae: Cnae): Alvo {
  if (!chaves.length) return alvo;
  const escolhidos = lista.filter((s) => chaves.includes(s.chave));
  const tipos = new Uint8Array(256);
  for (const s of escolhidos) tipos[s.id] = 1;
  const atividades = new Set(escolhidos.flatMap((s) => s.cnaes));
  const subs = alvo.subs.map((v, i) => (v && atividades.has(cnae.subs[i]![0]) ? 1 : 0));
  const divisoes = new Set(cnae.subs.flatMap(([codigo], i) => (subs[i] ? [Number(codigo.slice(0, 2))] : [])));
  return { subs, divisoes, todas: false, tipos };
}

/**
 * Liga ou desliga tipos de negócio. Um tipo que não existe entre os setores escolhidos (academia entre os compradores
 * de queijo) deixaria a busca vazia: nesse caso ela passa a valer para todos os setores.
 */
export function comEstesTipos(c: Consulta, sub: string[], categorias: Categoria[], lista: readonly SubtipoPublico[], cnae: Cnae): Partial<Consulta> {
  const setores = compradoresDe(c, categorias);
  if (!sub.length || !setores.length) return { sub };
  const { subs } = alvoDe(setores, cnae);
  const dentro = new Set(cnae.subs.flatMap(([codigo], i) => (subs[i] ? [codigo] : [])));
  const cabe = sub.every((chave) => lista.find((s) => s.chave === chave)?.cnaes.some((x) => dentro.has(x)));
  return cabe ? { sub } : { sub, setores: [], todos: true };
}

/** Quem o cliente quer achar: os setores escolhidos ou, sem escolha, quem compra o que ele vende. */
export function compradoresDe(c: Consulta, categorias: Categoria[]): string[] {
  if (c.setores.length || c.todos) return c.setores;
  return categorias.find((k) => k.id === c.vendo)?.compradores ?? [];
}
