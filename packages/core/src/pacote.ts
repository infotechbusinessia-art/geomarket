/** Formato dos arquivos públicos gerados por src/geomarket/pacotes.py, lido pelo site e pelo Worker. */

export type Atual = { versao: string; dados: string };

export type TotaisUf = {
  /** Empresas à venda, MEI (só contagem), população, renda per capita e linhas no arquivo. */
  v: number;
  mei: number;
  pop: number;
  r: number;
  n: number;
  /** Famílias por classe de renda. */
  f: number[];
  /** Por categoria: compradores, concorrentes e concorrentes MEI. */
  comp: number[];
  conc: number[];
  cmei: number[];
};

export type Brasil = {
  versao: string;
  bloco: number;
  bloco_etiquetas: number;
  linhas_por_bloco: number;
  /** Sem o campo, o pacote é anterior ao subtipo e tem 16 bytes por linha. */
  bytes_por_linha?: number;
  ufs: Record<string, TotaisUf>;
  margem_renda: number;
};

/** Listas paralelas: a posição é a mesma do município em todas elas. */
export type Estado = {
  uf: string;
  ib: number[];
  nome: string[];
  slug: string[];
  lat: number[];
  lon: number[];
  cx: Array<[y0: number, x0: number, y1: number, x1: number]>;
  pop: number[];
  r: number[];
  f: number[][];
  v: number[];
  mei: number[];
  /** Número do arquivo m/{UF}-{g}.json. */
  g: number[];
  comp: number[][];
  conc: number[][];
  cmei: number[][];
};

export type Municipio = {
  ib: number;
  /** Onde estão as linhas: primeira linha, primeiro byte e, por divisão, quantidade e tamanho. */
  l?: { l: number; o: number; d: number[]; n: number[]; z: number[] };
  s: { c: number[]; b: number[]; p: number[]; r: number[]; f: number[][]; y: number[]; x: number[] };
  b: { n: string[]; v: number[]; y: Array<number | null>; x: Array<number | null> };
  comp: Record<string, number[]>;
  conc: Record<string, number[]>;
  cmei: Record<string, number[]>;
};

/** Uma divisão CNAE em uma UF: por município, linha inicial, quantidade, byte, tamanho e contagem por subclasse. */
export type Divisao = { m: number[]; l: number[]; n: number[]; o: number[]; z: number[]; c: number[][]; /** Por subtipo; ausente em pacotes antigos. */ t?: number[][] };

export type Cidades = { uf: Array<[uf: string, n: number]>; ib: number[]; nome: string[]; v: number[] };
export type Cnae = { divisoes: Record<string, string>; subs: Array<[codigo: string, nome: string]> };
export type Categoria = {
  id: string;
  nome: string;
  grupo: string;
  palavras: string[];
  compradores: string[];
  concorrentes: string[];
};

/** Lista para o filtro do comprador. `chave` é o que vai no endereço da busca. */
export type SubtiposPublicos = {
  versao: string;
  subtipos: Array<{ id: number; chave: string; nome: string; grupo: string; cnaes: string[] }>;
};
export type SubtipoPublico = SubtiposPublicos["subtipos"][number];

export type ConsumoUf = {
  /** Por categoria: gasto mensal por família em cada uma das sete classes, e o erro relativo dele. */
  coef: number[][];
  cv: number[][];
  moradores: number;
};
export type Consumo = {
  precos_de: string;
  corrigido_ate: string;
  limites: number[];
  classes: string[];
  /** Por categoria: correção dos preços da pesquisa até o mês da base. */
  ipca: number[];
  /** Quilos por pessoa ao ano na POF 2017-2018, por UF, e a relação de cada classe com a média. */
  kg: Record<string, { uf: Record<string, number>; classe: number[] }>;
  ufs: Record<string, ConsumoUf>;
};

export const NENHUM = 65535;
export const BYTES_POR_LINHA = 16;

/** Características da empresa (byte `a`). */
export const A = { porte: 3, matriz: 4, simples: 8, pessoaNatural: 16 } as const;
/** Contato (byte `b`). */
export const B = {
  telefone: 1,
  celular: 2,
  email: 4,
  emailProprio: 8,
  telefoneContador: 16,
  emailContador: 32,
  doisTelefones: 64,
  site: 128,
} as const;
/** Enriquecimento (byte `e`). */
export const E = { nota: 7, redes: 8, cardapio: 16, sancao: 32, divida: 64 } as const;

/** Linhas anônimas de uma divisão em um município, em colunas. */
export type Segmento = {
  n: number;
  /** Número da primeira linha na UF. */
  linha: number;
  s: Uint16Array;
  a: Uint8Array;
  b: Uint8Array;
  /** Abertura em meses desde janeiro de 1900. */
  ab: Uint16Array;
  bi: Uint16Array;
  si: Uint16Array;
  lat: Uint16Array;
  lon: Uint16Array;
  score: Uint8Array;
  e: Uint8Array;
  /** Subtipo do negócio; 0 quando não foi identificado com segurança. */
  t: Uint8Array;
};

export function abrirSegmento(corpo: Uint8Array, n: number, linha: number, bytes = BYTES_POR_LINHA): Segmento {
  if (corpo.length !== n * bytes || bytes < BYTES_POR_LINHA) throw new Error("segmento com tamanho inesperado");
  let i = 0;
  const u8 = () => corpo.subarray(i, (i += n));
  const u16 = () => {
    const baixo = u8();
    const alto = u8();
    const v = new Uint16Array(n);
    for (let k = 0; k < n; k++) v[k] = baixo[k]! | (alto[k]! << 8);
    return v;
  };
  return {
    n,
    linha,
    s: u16(),
    a: u8(),
    b: u8(),
    ab: u16(),
    bi: u16(),
    si: u16(),
    lat: u16(),
    lon: u16(),
    score: u8(),
    e: u8(),
    t: bytes > BYTES_POR_LINHA ? u8() : new Uint8Array(n),
  };
}

/** Lista de números crescentes em texto curto: diferenças em varint, base64. */
export function compactar(numeros: readonly number[]): string {
  const bytes: number[] = [];
  let anterior = 0;
  for (const x of numeros) {
    let d = x - anterior;
    if (d < 0) throw new Error("a lista precisa estar em ordem crescente");
    anterior = x;
    while (d > 127) {
      bytes.push((d & 127) | 128);
      d = Math.floor(d / 128);
    }
    bytes.push(d);
  }
  return paraBase64(Uint8Array.from(bytes));
}

export function descompactar(texto: string): number[] {
  const bytes = deBase64(texto);
  const saida: number[] = [];
  let anterior = 0;
  for (let i = 0; i < bytes.length; ) {
    let d = 0;
    let peso = 1;
    let b: number;
    do {
      b = bytes[i++]!;
      d += (b & 127) * peso;
      peso *= 128;
    } while (b & 128 && i < bytes.length);
    anterior += d;
    saida.push(anterior);
  }
  return saida;
}

export function paraBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}

export function deBase64(texto: string): Uint8Array {
  const s = atob(texto);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

/** "São José do Rio Preto" → "sao-jose-do-rio-preto", igual ao slug do pipeline. */
export function slug(nome: string): string {
  return nome
    .normalize("NFKD")
    .replace(/[^\x00-\x7f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
