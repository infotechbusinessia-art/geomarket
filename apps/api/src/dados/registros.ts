import { ErroDeUso, type Env } from "../ambiente.js";
import { criarEtiquetador } from "./etiqueta.js";
import { fonteDe, type Fonte } from "./fonte.js";
import { brasil } from "./pacote.js";

/** Uma empresa como está no arquivo cifrado. Pessoa natural já chega sem nome, contato e endereço. */
export type Registro = {
  linha: number;
  cnpj: string;
  razao: string;
  fantasia: string;
  cnae: string;
  inicio: string;
  porte: string;
  capital: string;
  simples: boolean;
  matriz: boolean;
  unidades: number;
  pn: boolean;
  municipio: number;
  bairro: string;
  logradouro: string;
  numero: string;
  cep: string;
  fone1: string;
  fone2: string;
  foneContador: boolean;
  email: string;
  emailTipo: string;
  emailContador: boolean;
  setor: string;
  lat: string;
  lon: string;
  nivel: number;
  score: number;
  site: string;
  /** JSON com o que veio do enriquecimento, ou vazio. */
  extra: string;
};

const COLUNAS = 29;
const NONCE = 12;
const TAG = 16;

type Chave = { aes: CryptoKey; etiqueta: (cnpj: string) => number };
const chaves = new Map<string, Promise<Chave>>();

export async function chaveDosDados(env: Env): Promise<Chave> {
  const texto = env.GEOMARKET_DATA_KEY ?? "";
  if (!/^[0-9a-f]{64}$/i.test(texto)) {
    throw new ErroDeUso(503, "Os contatos ainda não foram liberados neste servidor. Nada foi cobrado.");
  }
  let p = chaves.get(texto);
  if (!p) {
    const bruta = Uint8Array.from(texto.match(/../g)!, (x) => parseInt(x, 16));
    p = crypto.subtle
      .importKey("raw", bruta, "AES-GCM", false, ["decrypt"])
      .then((aes) => ({ aes, etiqueta: criarEtiquetador(bruta) }));
    chaves.set(texto, p);
  }
  return p;
}

async function abrir(aes: CryptoKey, corpo: Uint8Array, contexto: string): Promise<Uint8Array> {
  const parte = corpo as Uint8Array<ArrayBuffer>;
  const claro = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: parte.subarray(0, NONCE), additionalData: new TextEncoder().encode(contexto) },
    aes,
    parte.subarray(NONCE),
  );
  const fluxo = new Blob([claro]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(fluxo).arrayBuffer());
}

const indices = new Map<string, Promise<Uint32Array>>();

async function indiceDe(fonte: Fonte, aes: CryptoKey, versao: string, uf: string): Promise<Uint32Array> {
  const chave = `${versao}/${uf}`;
  let p = indices.get(chave);
  if (!p) {
    p = fonte
      .indice(uf)
      .then((corpo) => abrir(aes, corpo, `${chave}/indice`))
      .then((b) => {
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        return Uint32Array.from({ length: b.byteLength / 4 }, (_, i) => v.getUint32(i * 4, true));
      });
    p.catch(() => indices.delete(chave));
    indices.set(chave, p);
  }
  return p;
}

/** Lê e decifra só os blocos que contêm as linhas pedidas (em ordem crescente). */
export async function lerRegistros(
  env: Env,
  versao: string,
  uf: string,
  linhas: readonly number[],
  fonte: Fonte = fonteDe(env, versao),
): Promise<Registro[]> {
  if (!linhas.length) return [];
  const { linhas_por_bloco: porBloco } = await brasil(env);
  const { aes } = await chaveDosDados(env);
  const indice = await indiceDe(fonte, aes, versao, uf);

  const porNumero = new Map<number, number[]>();
  for (const l of linhas) {
    const b = Math.floor(l / porBloco);
    if (b + 1 >= indice.length) throw new ErroDeUso(400, "Lista de empresas inválida. Refaça a busca.");
    porNumero.get(b)?.push(l) ?? porNumero.set(b, [l]);
  }
  // Blocos vizinhos vão em um pedido só.
  const faixas: Array<{ de: number; ate: number }> = [];
  for (const b of porNumero.keys()) {
    const ultima = faixas.at(-1);
    if (ultima && ultima.ate === b) ultima.ate = b + 1;
    else faixas.push({ de: b, ate: b + 1 });
  }
  const corpos = await fonte.ler(
    uf,
    faixas.map(({ de, ate }) => [indice[de]!, indice[ate]! - indice[de]!]),
  );

  const saida: Registro[] = [];
  for (const [k, { de, ate }] of faixas.entries()) {
    for (let b = de; b < ate; b++) {
      const corpo = corpos[k]!.subarray(indice[b]! - indice[de]!, indice[b + 1]! - indice[de]!);
      if (corpo.length <= NONCE + TAG) throw new Error(`bloco ${versao}/${uf}/${b} vazio`);
      const texto = new TextDecoder().decode(await abrir(aes, corpo, `${versao}/${uf}/${b}`));
      const doBloco = texto.split("\n");
      for (const l of porNumero.get(b)!) saida.push(interpretar(doBloco[l - b * porBloco]!, l));
    }
  }
  return saida;
}

function interpretar(texto: string, linha: number): Registro {
  const c = texto.split("\t");
  if (c.length !== COLUNAS) throw new Error(`linha ${linha} com ${c.length} colunas`);
  const t = (i: number) => c[i]!;
  return {
    linha,
    cnpj: t(0),
    razao: t(1),
    fantasia: t(2),
    cnae: t(3),
    inicio: t(4),
    porte: t(5),
    capital: t(6),
    simples: t(7) === "1",
    matriz: t(8) === "1",
    unidades: Number(t(9)),
    pn: t(10) === "1",
    municipio: Number(t(11)),
    bairro: t(12),
    logradouro: t(13),
    numero: t(14),
    cep: t(15),
    fone1: t(16),
    fone2: t(17),
    foneContador: t(18) === "1",
    email: t(19),
    emailTipo: t(20),
    emailContador: t(21) === "1",
    setor: t(22),
    lat: t(23),
    lon: t(24),
    nivel: Number(t(25)),
    score: Number(t(26)),
    site: t(27),
    extra: t(28),
  };
}
