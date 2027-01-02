import {
  A,
  B,
  E,
  NENHUM,
  type Brasil,
  type Categoria,
  type Cnae,
  type Divisao,
  type Estado,
  type Municipio,
  type Segmento,
  type SubtipoPublico,
} from "@infotech/core";
import { consumoMensal, participacao, quilosPorMes, type Faixa } from "@infotech/mercado";
import { coordenada, municipiosDaArea, recortar, type Caixa, type Ponto, type Recorte } from "./area";
import { alvoDe, compradoresDe, comTipos, type Alvo, type Consulta } from "./consulta";
import { brasil, categorias, cnae, consumo, divisao, estado, municipio, segmento, subtipos, trechosDoMunicipio, type Trecho } from "./pacote";

/** Acima disto a lista não abre: seria pesado demais em uma rede de celular. */
export const MAX_DOWNLOAD = 12_000_000;

export class BuscaGrande extends Error {
  constructor(readonly bytes: number) {
    super("busca grande demais");
  }
}

/** Meses desde janeiro de 1900 até o mês da base ("2026-11"). */
export function mesDaBase(versao: string): number {
  return (Number(versao.slice(0, 4)) - 1900) * 12 + Number(versao.slice(5, 7)) - 1;
}

/** Regras que dependem só da linha: setor, contato, porte, idade e enriquecimento. */
/** Linhas da UF com site, cardápio ou nota achados pelos robôs e ainda fora do pacote publicado (D1). */
export type SinaisRobos = { site: ReadonlySet<number>; cardapio: ReadonlySet<number>; nota: ReadonlySet<number> };

const SEM_ROBOS: SinaisRobos = { site: new Set(), cardapio: new Set(), nota: new Set() };
const sinaisPorUf = new Map<string, Promise<SinaisRobos>>();

/** Busca uma vez por UF os sinais dos robôs. Se a API falhar, os filtros seguem só com o pacote. */
export function sinaisDosRobos(uf: string): Promise<SinaisRobos> {
  let p = sinaisPorUf.get(uf);
  if (!p) {
    p = fetch(`/api/enriquecimento/sinais?uf=${encodeURIComponent(uf)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as { site?: number[]; cardapio?: number[]; nota?: number[] };
        return { site: new Set(d.site ?? []), cardapio: new Set(d.cardapio ?? []), nota: new Set(d.nota ?? []) };
      })
      .catch(() => {
        sinaisPorUf.delete(uf);
        return SEM_ROBOS;
      });
    sinaisPorUf.set(uf, p);
  }
  return p;
}

export function testeDeLinha(
  c: Consulta,
  alvo: Alvo,
  hoje: number,
  robos: SinaisRobos = SEM_ROBOS,
): (s: Segmento, i: number) => boolean {
  const portes = c.porte.length ? new Set(c.porte) : null;
  const contato = { "": 0, algum: B.telefone | B.email, telefone: B.telefone, celular: B.celular, email: B.email }[c.contato];
  const incluiEi = c.ei || c.natureza === "todos" || c.natureza === "ei";
  return (s, i) => {
    if (!alvo.subs[s.s[i]!]) return false;
    if (alvo.tipos && !(s.t && alvo.tipos[s.t[i]!])) return false;
    const a = s.a[i]!;
    const b = s.b[i]!;
    const e = s.e[i]!;
    const ehPn = Boolean(a & A.pessoaNatural);
    if (!incluiEi && ehPn) return false;
    if (c.natureza === "ei" && !ehPn) return false;
    if (contato && !(b & contato)) return false;
    if (portes && !portes.has(a & A.porte)) return false;
    if (c.simples === "sim" && !(a & A.simples)) return false;
    if (c.simples === "nao" && a & A.simples) return false;
    if (c.unidade === "matriz" && !(a & A.matriz)) return false;
    if (c.unidade === "filial" && a & A.matriz) return false;
    if (c.faixaNota) {
      const sc = s.score[i]!;
      if (c.faixaNota === "excelente" && sc < 80) return false;
      if (c.faixaNota === "boa" && (sc < 60 || sc >= 80)) return false;
      if (c.faixaNota === "regular" && (sc < 40 || sc >= 60)) return false;
      if (c.faixaNota === "fraca" && sc >= 40) return false;
    }
    // Empresário individual (2135) nunca conta como tendo site, cardápio ou nota.
    const linhaUf = s.linha + i;
    const pj = !ehPn;
    if (c.site && !(b & B.site) && !(pj && robos.site.has(linhaUf))) return false;
    if (c.reputacao && !(e & E.nota) && !(pj && robos.nota.has(linhaUf))) return false;
    if (c.semSancao && e & (E.sancao | E.divida)) return false;
    if (c.cardapio && !(e & E.cardapio) && !(pj && robos.cardapio.has(linhaUf))) return false;
    if (c.semContador && b & (B.telefoneContador | B.emailContador)) return false;
    if (c.idade) {
      const meses = hoje - s.ab[i]!;
      if (c.idade === "1m" && meses > 1) return false;
      if (c.idade === "3m" && meses > 3) return false;
      if (c.idade === "12m" && meses >= 12) return false;
      if (c.idade === "1a3" && (meses < 12 || meses >= 36)) return false;
      if (c.idade === "3a5" && (meses < 36 || meses >= 60)) return false;
      if (c.idade === "5a10" && (meses < 60 || meses >= 120)) return false;
      if (c.idade === "10mais" && meses < 120) return false;
      if (c.idade === "1a5" && (meses <= 12 || meses > 60)) return false;
      if (c.idade === "5mais" && meses <= 60) return false;
    }
    return true;
  };
}

/** Sem coordenada (pessoa natural ou endereço não achado), vale o setor censitário e depois o bairro. */
export function testeDeLugar(r: Recorte, caixa: Caixa): (s: Segmento, i: number) => boolean {
  if (r.inteiro) return () => true;
  return (s, i) => {
    const y = s.lat[i]!;
    if (r.ponto && y !== NENHUM) {
      return r.ponto([coordenada(y, caixa[0], caixa[2]), coordenada(s.lon[i]!, caixa[1], caixa[3])]);
    }
    const bi = s.bi[i]!;
    const si = s.si[i]!;
    if (r.porBairro) return bi !== NENHUM && Boolean(r.bairro[bi]);
    if (si !== NENHUM) return Boolean(r.setor[si]);
    return bi !== NENHUM && Boolean(r.bairro[bi]);
  };
}

export type Grupo = { mun: number; seg: Segmento };

/** Empresas achadas, da melhor nota para a pior. `g` aponta para o grupo e `i` para a linha dentro dele. */
export type Achados = {
  uf: string;
  grupos: Grupo[];
  total: number;
  g: Uint16Array;
  i: Uint32Array;
  telefone: number;
  email: number;
  site: number;
  vertical: number;
  /** Empresas cujo tipo de negócio não foi identificado. */
  semTipo: number;
  /** Pessoas naturais que a busca deixou de fora. */
  eiFora: number;
};

export function juntar(uf: string, grupos: Grupo[], aceita: (g: Grupo, i: number) => boolean, ei: boolean): Achados {
  const porNota: number[] = new Array(256).fill(0);
  const escolhidas = grupos.map((g) => {
    const v = new Uint8Array(g.seg.n);
    for (let i = 0; i < g.seg.n; i++) {
      if (!aceita(g, i)) continue;
      if (!ei && g.seg.a[i]! & A.pessoaNatural) {
        v[i] = 2;
        continue;
      }
      v[i] = 1;
      porNota[g.seg.score[i]!]!++;
    }
    return v;
  });
  const inicio: number[] = new Array(256).fill(0);
  for (let nota = 254; nota >= 0; nota--) inicio[nota] = inicio[nota + 1]! + porNota[nota + 1]!;
  const total = porNota.reduce((a, b) => a + b, 0);
  const r: Achados = {
    uf,
    grupos,
    total,
    g: new Uint16Array(total),
    i: new Uint32Array(total),
    telefone: 0,
    email: 0,
    site: 0,
    vertical: 0,
    semTipo: 0,
    eiFora: 0,
  };
  grupos.forEach(({ seg }, k) => {
    const v = escolhidas[k]!;
    for (let i = 0; i < seg.n; i++) {
      if (v[i] === 2) r.eiFora++;
      if (v[i] !== 1) continue;
      const onde = inicio[seg.score[i]!]!++;
      r.g[onde] = k;
      r.i[onde] = i;
      const b = seg.b[i]!;
      if (b & B.telefone) r.telefone++;
      if (b & B.email) r.email++;
      if (b & B.site) r.site++;
      if (temVertical(seg, i)) r.vertical++;
      if (!seg.t[i]) r.semTipo++;
    }
  });
  return r;
}

export const temVertical = (s: Segmento, i: number) => Boolean(s.e[i]! & (E.nota | E.cardapio));

export type Contexto = { br: Brasil; estado: Estado; cnae: Cnae; categorias: Categoria[]; subtipos: SubtipoPublico[] };

export async function contextoDe(uf: string): Promise<Contexto> {
  const [br, e, c, k, t] = await Promise.all([brasil(), estado(uf), cnae(), categorias(), subtipos()]);
  return { br, estado: e, cnae: c, categorias: k, subtipos: t.subtipos };
}

const alvoDaConsulta = (c: Consulta, ctx: Contexto) =>
  comTipos(alvoDe(compradoresDe(c, ctx.categorias), ctx.cnae), c.sub, ctx.subtipos, ctx.cnae);

type Parte = { mun: number; caixa: Caixa; m: Municipio; recorte: Recorte };

async function partesDa(c: Consulta, e: Estado): Promise<Parte[]> {
  const muns = municipiosDaArea(e, c.cidade, c.area);
  const partes = await Promise.all(
    muns.map(async (mun) => {
      const m = await municipio(e, mun);
      const caixa = e.cx[mun]!;
      return { mun, caixa, m, recorte: recortar(m, caixa, c.area) };
    }),
  );
  return partes.filter((p) => p.recorte.inteiro || p.recorte.setor.includes(1) || p.recorte.bairro.includes(1) || p.recorte.ponto);
}

async function baixarGrupos(uf: string, pedidos: Array<{ mun: number; t: Trecho }>, limite: number): Promise<Grupo[]> {
  const bytes = pedidos.reduce((s, p) => s + p.t.z, 0);
  if (bytes > limite) throw new BuscaGrande(bytes);
  return Promise.all(pedidos.map(async ({ mun, t }) => ({ mun, seg: await segmento(uf, t) })));
}

/** Lista as empresas da consulta em um município ou em uma área desenhada. */
export async function buscarNaArea(c: Consulta, limite = MAX_DOWNLOAD): Promise<Achados> {
  const ctx = await contextoDe(c.uf);
  const alvo = alvoDaConsulta(c, ctx);
  const partes = await partesDa(c, ctx.estado);
  const grupos = await baixarGrupos(
    c.uf,
    // Sem nenhuma divisão, `trechosDoMunicipio` devolveria todas.
    (alvo.todas || alvo.divisoes.size ? partes : []).flatMap((p) => trechosDoMunicipio(p.m, alvo.divisoes).map((t) => ({ mun: p.mun, t }))),
    limite,
  );
  return await selecionar(c, ctx, alvo, grupos, new Map(partes.map((p) => [p.mun, testeDeLugar(p.recorte, p.caixa)])));
}

/** Lista as empresas da consulta no estado inteiro. Só com setor escolhido. */
export async function buscarNoEstado(c: Consulta, limite = MAX_DOWNLOAD): Promise<Achados> {
  const ctx = await contextoDe(c.uf);
  const alvo = alvoDaConsulta(c, ctx);
  if (alvo.todas) throw new BuscaGrande(Infinity);
  const grupos = await baixarGrupos(c.uf, await trechosDoEstado(c.uf, alvo), limite);
  return await selecionar(c, ctx, alvo, grupos, null);
}

/** A busca sem cidade nem área desenhada é no estado todo. */
export const noEstadoInteiro = (c: Consulta) => c.cidade === null && c.area.tipo !== "raio" && c.area.tipo !== "poligono";

export const buscar = (c: Consulta, limite = MAX_DOWNLOAD): Promise<Achados> =>
  noEstadoInteiro(c) ? buscarNoEstado(c, limite) : buscarNaArea(c, limite);

async function trechosDoEstado(uf: string, alvo: Alvo) {
  const partes = await Promise.all([...alvo.divisoes].map(async (dv) => ({ dv, d: await divisao(uf, dv) })));
  return partes.flatMap(({ dv, d }) =>
    d.m.flatMap((mun, k) =>
      contarEm(d, k, alvo) ? [{ mun, t: { dv, n: d.n[k]!, linha: d.l[k]!, o: d.o[k]!, z: d.z[k]! } }] : [],
    ),
  );
}

const contarSubs = (esparso: number[], alvo: Alvo) => {
  let n = 0;
  for (let i = 0; i < esparso.length; i += 2) if (alvo.subs[esparso[i]!]) n += esparso[i + 1]!;
  return n;
};

/** Empresas do alvo em um município da divisão. Com tipo escolhido, vale a contagem por tipo. */
const contarEm = (d: Divisao, k: number, alvo: Alvo) => {
  if (!alvo.tipos) return contarSubs(d.c[k]!, alvo);
  const t = d.t?.[k] ?? [];
  let n = 0;
  for (let i = 0; i < t.length; i += 2) if (alvo.tipos[t[i]!]) n += t[i + 1]!;
  return n;
};

async function selecionar(
  c: Consulta,
  ctx: Contexto,
  alvo: Alvo,
  grupos: Grupo[],
  lugar: Map<number, (s: Segmento, i: number) => boolean> | null,
): Promise<Achados> {
  // A pessoa natural passa pelo filtro para ser contada; `juntar` decide se ela entra na lista.
  const robos = c.site || c.cardapio || c.reputacao ? await sinaisDosRobos(c.uf) : SEM_ROBOS;
  const linha = testeDeLinha({ ...c, ei: true }, alvo, mesDaBase(ctx.br.versao), robos);
  const r = juntar(c.uf, grupos, (g, i) => linha(g.seg, i) && (!lugar || lugar.get(g.mun)!(g.seg, i)), c.ei);
  // O resumo "com site" conta também o site achado pelo robô, igual ao filtro e ao cartão.
  if (robos.site.size) {
    for (let k = 0; k < r.total; k++) {
      const seg = r.grupos[r.g[k]!]!.seg;
      const i = r.i[k]!;
      if (!(seg.b[i]! & B.site) && !(seg.a[i]! & A.pessoaNatural) && robos.site.has(seg.linha + i)) r.site++;
    }
  }
  return r;
}

/** Empresas à venda por município do estado, sem filtros de contato, porte ou idade. `tipos`: chaves de tipo de negócio. */
export async function contarPorMunicipio(
  uf: string,
  codigos: readonly string[],
  tipos: readonly string[] = [],
): Promise<{ n: Uint32Array; bytes: number }> {
  const [e, c, lista] = await Promise.all([estado(uf), cnae(), tipos.length ? subtipos() : null]);
  const alvo = comTipos(alvoDe(codigos, c), tipos, lista?.subtipos ?? [], c);
  if (alvo.todas) return { n: Uint32Array.from(e.v), bytes: Infinity };
  const n = new Uint32Array(e.ib.length);
  let bytes = 0;
  for (const d of await Promise.all([...alvo.divisoes].map((dv) => divisao(uf, dv)))) {
    d.m.forEach((mun, k) => {
      const x = contarEm(d, k, alvo);
      n[mun]! += x;
      if (x) bytes += d.z[k]!;
    });
  }
  return { n, bytes };
}

/** Empresas por tipo de negócio (número do tipo → quantidade) na cidade ou no estado, sem os outros filtros. */
export async function contarTipos(uf: string, cidade: number | null, divisoes: readonly number[]): Promise<Map<number, number>> {
  const e = await estado(uf);
  const mun = cidade === null ? -1 : e.ib.indexOf(cidade);
  const total = new Map<number, number>();
  for (const d of await Promise.all(divisoes.map((dv) => divisao(uf, dv)))) {
    d.m.forEach((m, k) => {
      if (cidade !== null && m !== mun) return;
      const t = d.t?.[k] ?? [];
      for (let i = 0; i < t.length; i += 2) total.set(t[i]!, (total.get(t[i]!) ?? 0) + t[i + 1]!);
    });
  }
  return total;
}

/** Acha uma empresa pelo número da linha dela na UF. */
export async function acharLinha(uf: string, cidade: number, linha: number): Promise<{ grupo: Grupo; i: number; m: Municipio } | null> {
  const e = await estado(uf);
  const mun = e.ib.indexOf(cidade);
  if (mun < 0) return null;
  const m = await municipio(e, mun);
  const t = trechosDoMunicipio(m).find((x) => linha >= x.linha && linha < x.linha + x.n);
  return t ? { grupo: { mun, seg: await segmento(uf, t) }, i: linha - t.linha, m } : null;
}

export type Mercado = {
  populacao: number;
  /** Renda média por pessoa, em reais de 2022 (Censo). */
  renda: number;
  familias: number[];
  categoria: Categoria | null;
  consumo: Faixa | null;
  quilos: number | null;
  concorrentes: number | null;
  concorrentesMei: number | null;
  participacao: { baixo: number; alto: number } | null;
};

/** População, consumo e concorrência da área escolhida. */
export async function analisar(c: Consulta): Promise<Mercado> {
  const [ctx, tabela] = await Promise.all([contextoDe(c.uf), consumo()]);
  const e = ctx.estado;
  const k = ctx.categorias.findIndex((x) => x.id === c.vendo);
  const categoria = ctx.categorias[k] ?? null;
  const familias: number[] = new Array(7).fill(0);
  let populacao = 0;
  let renda = 0;
  let conc = 0;
  let mei = 0;

  if (c.area.tipo === "tudo") {
    for (const i of municipiosDaArea(e, c.cidade, c.area)) {
      populacao += e.pop[i]!;
      renda += e.r[i]! * e.pop[i]!;
      familias.forEach((_, f) => (familias[f]! += e.f[f]![i]!));
      if (categoria) {
        conc += e.conc[k]![i]!;
        mei += e.cmei[k]![i]!;
      }
    }
  } else {
    const partes = await partesDa(c, e);
    for (const { m, recorte } of partes) {
      m.s.p.forEach((p, i) => {
        if (!recorte.setor[i]) return;
        populacao += p;
        renda += m.s.r[i]! * p;
        familias.forEach((_, f) => (familias[f]! += m.s.f[f]![i]!));
      });
      const esparso = m.cmei[String(k)] ?? [];
      for (let i = 0; i < esparso.length; i += 2) mei += (recorte.parteDoBairro[esparso[i]!] ?? 0) * esparso[i + 1]!;
    }
    if (categoria?.concorrentes.length) {
      const alvo = alvoDe(categoria.concorrentes, ctx.cnae);
      const grupos = await baixarGrupos(
        c.uf,
        partes.flatMap((p) => trechosDoMunicipio(p.m, alvo.divisoes).map((t) => ({ mun: p.mun, t }))),
        MAX_DOWNLOAD,
      );
      const lugar = new Map(partes.map((p) => [p.mun, testeDeLugar(p.recorte, p.caixa)]));
      for (const { mun, seg } of grupos) {
        const dentro = lugar.get(mun)!;
        for (let i = 0; i < seg.n; i++) if (alvo.subs[seg.s[i]!] && dentro(seg, i)) conc++;
      }
    }
  }
  mei = Math.round(mei);
  return {
    populacao: Math.round(populacao),
    renda: populacao ? renda / populacao : 0,
    familias,
    categoria,
    consumo: categoria && consumoMensal(tabela, c.uf, k, familias, ctx.br.margem_renda),
    quilos: categoria && quilosPorMes(tabela, c.uf, categoria.id, familias),
    concorrentes: categoria && conc,
    concorrentesMei: categoria && mei,
    participacao: categoria && participacao(populacao, conc, mei),
  };
}

/** Números das linhas, em ordem crescente, para o carrinho. */
export function linhasDe(a: Achados, quantas = a.total): number[] {
  const saida: number[] = [];
  for (let k = 0; k < Math.min(quantas, a.total); k++) saida.push(a.grupos[a.g[k]!]!.seg.linha + a.i[k]!);
  return saida.sort((x, y) => x - y);
}

export function pontoDe(e: Estado, g: Grupo, i: number): Ponto | null {
  const y = g.seg.lat[i]!;
  const x = g.seg.lon[i]!;
  if (y === NENHUM || x === NENHUM) return null;
  const [y0, x0, y1, x1] = e.cx[g.mun]!;
  return [coordenada(y, y0, y1), coordenada(x, x0, x1)];
}

/** Quantas empresas achadas há em cada bairro de um município. */
export function porBairro(a: Achados, mun: number, bairros: number): Uint32Array {
  const n = new Uint32Array(bairros);
  for (let k = 0; k < a.total; k++) {
    const g = a.grupos[a.g[k]!]!;
    const bi = g.seg.bi[a.i[k]!]!;
    if (g.mun === mun && bi < bairros) n[bi]!++;
  }
  return n;
}
