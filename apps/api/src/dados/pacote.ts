import type { Atual, Brasil } from "@infotech/core";
import { ErroDeUso, type Env } from "../ambiente.js";

/** Parte pública do pacote de dados, lida dos arquivos do próprio site. */

const SITE = "https://geomarket.local";

async function pedir(env: Env, caminho: string): Promise<Response> {
  const r = await env.ASSETS.fetch(SITE + caminho);
  if (!r.ok) throw new Error(`${caminho}: ${r.status}`);
  return r;
}

/** Guarda a resposta enquanto a instância viver. Um deploy novo começa instâncias novas. */
function guardar<T>(fazer: (env: Env) => Promise<T>): (env: Env) => Promise<T> {
  const porSite = new WeakMap<object, Promise<T>>();
  return (env) => {
    let p = porSite.get(env.ASSETS);
    if (!p) {
      p = fazer(env).catch((erro) => {
        porSite.delete(env.ASSETS);
        throw erro;
      });
      porSite.set(env.ASSETS, p);
    }
    return p;
  };
}

export const atual = guardar(async (env) => (await (await pedir(env, "/dados/atual.json")).json()) as Atual);
export const brasil = guardar(
  async (env) => (await (await pedir(env, `${(await atual(env)).dados}/br.json`)).json()) as Brasil,
);

/** Um dos arquivos JSON da versão no ar. */
export async function lerJson<T>(env: Env, nome: string): Promise<T> {
  return (await (await pedir(env, `${(await atual(env)).dados}/${nome}.json`)).json()) as T;
}

/** Etiqueta de cada linha, na mesma ordem. `linhas` precisa estar em ordem crescente. */
export async function etiquetasDe(env: Env, uf: string, linhas: readonly number[]): Promise<Uint32Array> {
  const [{ dados }, br] = await Promise.all([atual(env), brasil(env)]);
  const porArquivo = br.bloco_etiquetas / 4;
  const saida = new Uint32Array(linhas.length);
  let arquivo = -1;
  let bloco = new DataView(new ArrayBuffer(0));
  for (let i = 0; i < linhas.length; i++) {
    const n = Math.floor(linhas[i]! / porArquivo);
    if (n !== arquivo) {
      bloco = new DataView(await (await pedir(env, `${dados}/t/${uf}/${n}.bin`)).arrayBuffer());
      arquivo = n;
    }
    saida[i] = bloco.getUint32((linhas[i]! % porArquivo) * 4, true);
  }
  return saida;
}

export type Sinais = { completo: (linha: number) => boolean; vertical: (linha: number) => boolean };
const nenhum: Sinais = { completo: () => false, vertical: () => false };

/** Quais linhas têm os dados das fichas Completo e Vertical. Dois mapas de bits por UF. */
export async function sinaisDe(env: Env, uf: string): Promise<Sinais> {
  const [{ dados }, br] = await Promise.all([atual(env), brasil(env)]);
  const r = await env.ASSETS.fetch(`${SITE}${dados}/f/${uf}.bin`);
  if (r.status === 404) return nenhum;
  if (!r.ok) throw new Error(`sinais ${uf}: ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  const metade = Math.ceil(br.ufs[uf]!.n / 8);
  const bit = (inicio: number) => (linha: number) => Boolean(b[inicio + (linha >> 3)]! & (128 >> (linha & 7)));
  return { completo: bit(0), vertical: bit(metade) };
}

export async function conferirLinhas(env: Env, uf: string, linhas: readonly number[]): Promise<void> {
  const total = (await brasil(env)).ufs[uf]?.n;
  if (!total) throw new ErroDeUso(400, "Estado não encontrado.");
  if (!linhas.every((l, i) => Number.isSafeInteger(l) && l >= 0 && l < total && (!i || l > linhas[i - 1]!))) {
    throw new ErroDeUso(400, "Lista de empresas inválida. Refaça a busca.");
  }
}
