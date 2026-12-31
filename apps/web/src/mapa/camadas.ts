import { ufDoCodigo, type Brasil, type Consumo, type Estado, type Municipio } from "@infotech/core";
import { arredondar } from "@infotech/mercado";
import { numero, reaisInteiros } from "../lib/formato";

export type Camada = "" | "renda" | "populacao" | "consumo" | "oportunidade";

export const CORES = ["#dbe7fd", "#a9c5f9", "#6f9bf2", "#3b6fdd", "#1a3f9e"];
export const SEM_DADO = "#c3cad6";

/** Uma camada pronta para pintar: valor por município e por setor censitário, e onde cada cor começa. */
export type Pintura = {
  camada: Exclude<Camada, "">;
  titulo: string;
  municipio: (m: number, p: number, r: number) => number | null;
  setor: (m: number, i: number, p: number, r: number, classes: string) => number | null;
  cortesMunicipio: number[];
  cortesSetor: number[];
  escrever: (v: number) => string;
  aviso: string | null;
};

/** Quatro cortes que dividem os valores em cinco grupos do mesmo tamanho. */
export function quintis(valores: readonly number[]): number[] {
  const v = valores.filter((x) => x > 0).sort((a, b) => a - b);
  if (v.length < 5) return [];
  return [0.2, 0.4, 0.6, 0.8].map((q) => v[Math.floor(q * (v.length - 1))]!);
}

export function faixaDe(valor: number, cortes: readonly number[]): number {
  let i = 0;
  while (i < cortes.length && valor >= cortes[i]!) i++;
  return i;
}

/** Renda usa os mesmos cortes no país todo, para comparar um lugar com outro. Em reais por pessoa, Censo 2022. */
const CORTES_RENDA = [900, 1400, 2200, 4000];

export type EmFoco = { uf: string; ib: number; m: Municipio };

export function montarPintura(
  camada: Camada,
  dados: { br: Brasil; estado: Estado; consumo: Consumo; k: number; nomeCategoria: string | null; foco: EmFoco | null },
): Pintura | null {
  if (!camada) return null;
  const { estado: e, consumo, k, foco } = dados;
  if (camada === "renda") {
    return {
      camada,
      titulo: "Renda por pessoa, por mês",
      municipio: (_, p, r) => (p ? r : null),
      setor: (_, __, p, r) => (p && r ? r : null),
      cortesMunicipio: CORTES_RENDA,
      cortesSetor: CORTES_RENDA,
      escrever: (v) => reaisInteiros(arredondar(v)),
      aviso: null,
    };
  }
  if (camada === "populacao") {
    return {
      camada,
      titulo: "Moradores",
      municipio: (_, p) => p || null,
      setor: (_, __, p) => p || null,
      cortesMunicipio: quintis(e.pop),
      cortesSetor: quintis(foco?.m.s.p ?? []).length ? quintis(foco!.m.s.p) : [150, 350, 500, 700],
      escrever: (v) => numero(arredondar(v)),
      aviso: null,
    };
  }
  if (k < 0) return null;

  const coef = (uf: string) => consumo.ufs[uf]!.coef[k]!.map((x) => x * consumo.ipca[k]!);
  const doEstado = coef(e.uf);
  const consumoMun = e.ib.map((_, i) => doEstado.reduce((s, x, f) => s + x * e.f[f]![i]!, 0));
  const setoresDoFoco = foco && consumoPorSetor(foco.m, coef(foco.uf));
  const comum = { camada, escrever: (v: number) => reaisInteiros(arredondar(v)) };

  if (camada === "consumo") {
    const porUf = new Map<string, number[]>();
    return {
      ...comum,
      titulo: `Consumo de ${dados.nomeCategoria?.toLowerCase()}, por mês`,
      municipio: tabela(e.ib, consumoMun),
      setor(m, _, __, ___, classes) {
        const uf = ufDoCodigo(m);
        let c = porUf.get(uf);
        if (!c) porUf.set(uf, (c = coef(uf)));
        let total = 0;
        classes.split(",").forEach((x, f) => (total += Number(x) * c![f]!));
        return total || null;
      },
      cortesMunicipio: quintis(consumoMun),
      cortesSetor: quintis(setoresDoFoco ?? []),
      aviso: null,
    };
  }

  // Oportunidade: quanto de consumo há para cada concorrente, contando MEI e uma empresa a mais (a sua).
  const oport = consumoMun.map((c, i) => c / (e.conc[k]![i]! + e.cmei[k]![i]! + 1));
  const porBairro = foco && setoresDoFoco ? oportunidadePorBairro(foco.m, k, setoresDoFoco) : null;
  return {
    ...comum,
    titulo: `Consumo de ${dados.nomeCategoria?.toLowerCase()} por concorrente, por mês`,
    municipio: tabela(e.ib, oport),
    setor: (m, i) => (foco && m === foco.ib && porBairro ? (porBairro[foco.m.s.b[i]!] ?? null) : null),
    cortesMunicipio: quintis(oport),
    cortesSetor: quintis(porBairro ?? []),
    aviso: "De perto, a cor é do bairro inteiro.",
  };
}

function tabela(ib: readonly number[], valores: readonly number[]) {
  const t = new Map(ib.map((m, i) => [m, valores[i]!]));
  return (m: number) => t.get(m) ?? null;
}

export function consumoPorSetor(m: Municipio, coef: readonly number[]): number[] {
  return m.s.p.map((_, i) => coef.reduce((s, x, f) => s + x * m.s.f[f]![i]!, 0));
}

export function oportunidadePorBairro(m: Municipio, k: number, consumoSetor: readonly number[]): number[] {
  const n = m.b.n.length;
  const consumo = new Float64Array(n);
  m.s.b.forEach((b, i) => {
    if (b < n) consumo[b]! += consumoSetor[i]!;
  });
  const rivais = new Float64Array(n);
  for (const t of [m.conc, m.cmei]) {
    const v = t[String(k)] ?? [];
    for (let i = 0; i < v.length; i += 2) rivais[v[i]!]! += v[i + 1]!;
  }
  return Array.from(consumo, (c, b) => c / (rivais[b]! + 1));
}

/** Cor dos pontos na rua. */
export type CorDoPonto = "atividade" | "porte" | "dados";

const GRUPOS: Array<[nome: string, cor: string, divisoes: (d: number) => boolean]> = [
  ["Alimentação", "#d9480f", (d) => d === 56],
  ["Comércio", "#1d4ed8", (d) => d >= 45 && d <= 47],
  ["Indústria e construção", "#7c3aed", (d) => d >= 5 && d <= 43],
  ["Saúde, beleza e educação", "#0f766e", (d) => d === 85 || d === 86 || d === 87 || d === 96 || d === 93],
  ["Outros serviços", "#475569", () => true],
];
const PORTES: Array<[string, string]> = [
  ["Não informado", "#64748b"],
  ["Microempresa", "#1d4ed8"],
  ["Pequeno porte", "#0f766e"],
  ["Médio ou grande", "#d9480f"],
];
const DADOS: Array<[string, string]> = [
  ["Essencial", "#475569"],
  ["Completo: tem site", "#1d4ed8"],
  ["Vertical: tem nota", "#0f766e"],
];
/** `s` posição da subclasse, `p` porte e `f` contatos, como gravados nos azulejos de pontos. */
export type PropsDoPonto = { l: number; u: number; s: number; b: number; p: number; f: number; a: number; n: number; q: number };

export function legendaDosPontos(modo: CorDoPonto): Array<[string, string]> {
  if (modo === "porte") return PORTES;
  if (modo === "dados") return DADOS;
  return GRUPOS.map(([nome, cor]) => [nome, cor]);
}

export function corDoPonto(modo: CorDoPonto, p: PropsDoPonto, divisoes: Uint8Array): string {
  if (modo === "porte") return PORTES[p.p]![1];
  if (modo === "dados") return DADOS[p.f >> 3 ? 2 : p.f & 4 ? 1 : 0]![1];
  return GRUPOS.find(([, , e]) => e(divisoes[p.s]!))![1];
}
