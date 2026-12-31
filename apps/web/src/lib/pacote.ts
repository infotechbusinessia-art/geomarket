import {
  abrirSegmento,
  BYTES_POR_LINHA,
  type Atual,
  type Brasil,
  type Categoria,
  type Cidades,
  type Cnae,
  type Consumo,
  type Divisao,
  type Estado,
  type Municipio,
  type Segmento,
  type SubtiposPublicos,
} from "@infotech/core";
import { unzlibSync } from "fflate";

/** Leitura dos arquivos públicos da base. Tudo é baixado uma vez por visita e só quando a tela pede. */

const pedidos = new Map<string, Promise<unknown>>();

function umaVez<T>(chave: string, fazer: () => Promise<T>): Promise<T> {
  let p = pedidos.get(chave) as Promise<T> | undefined;
  if (!p) {
    p = fazer().catch((erro) => {
      pedidos.delete(chave);
      throw erro;
    });
    pedidos.set(chave, p);
  }
  return p;
}

async function baixar(url: string): Promise<Response> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r;
}

export const atual = () => umaVez("atual", async () => (await (await baixar("/dados/atual.json")).json()) as Atual);

const arquivo = <T,>(caminho: string) =>
  umaVez(caminho, async () => (await (await baixar(`${(await atual()).dados}/${caminho}`)).json()) as T);

export const brasil = () => arquivo<Brasil>("br.json");
export const cidades = () => arquivo<Cidades>("cidades.json");
export const cnae = () => arquivo<Cnae>("cnae.json");
export const categorias = () => arquivo<Categoria[]>("categorias.json");
/** Pacote anterior ao subtipo não tem o arquivo: o filtro só não aparece. */
export const subtipos = () =>
  arquivo<SubtiposPublicos>("subtipos.json").catch((erro) => {
    if (String(erro).includes("404")) return { versao: "", subtipos: [] } satisfies SubtiposPublicos;
    throw erro;
  });
export const consumo = () => arquivo<Consumo>("consumo.json");
export const estado = (uf: string) => arquivo<Estado>(`uf/${uf}.json`);
export const divisao = (uf: string, dv: number) =>
  arquivo<Divisao>(`s/${uf}/${String(dv).padStart(2, "0")}.json`).catch((erro) => {
    // UF sem nenhuma empresa na divisão não tem o arquivo.
    if (String(erro).includes("404")) return { m: [], l: [], n: [], o: [], z: [], c: [] } satisfies Divisao;
    throw erro;
  });

export async function municipio(e: Estado, i: number): Promise<Municipio> {
  const grupo = await arquivo<Record<string, Municipio>>(`m/${e.uf}-${e.g[i]}.json`);
  return grupo[String(e.ib[i])]!;
}

/** Blocos de tamanho fixo. Guarda os últimos usados; o resto fica por conta do cache do navegador. */
const MAX_BLOCOS = 48;
const blocos = new Map<string, Promise<Uint8Array>>();

export function bloco(prefixo: string, n: number): Promise<Uint8Array> {
  const chave = `${prefixo}/${n}`;
  let p = blocos.get(chave);
  if (p) {
    blocos.delete(chave);
  } else {
    p = atual()
      .then(({ dados }) => baixar(`${dados}/${chave}.bin`))
      .then(async (r) => new Uint8Array(await r.arrayBuffer()));
    p.catch(() => blocos.delete(chave));
  }
  blocos.set(chave, p);
  if (blocos.size > MAX_BLOCOS) blocos.delete(blocos.keys().next().value!);
  return p;
}

/** Um trecho de um arquivo grande, montado com os blocos que o cobrem. */
export async function trecho(prefixo: string, inicio: number, tamanho: number, porBloco: number): Promise<Uint8Array> {
  const primeiro = Math.floor(inicio / porBloco);
  const ultimo = Math.floor((inicio + tamanho - 1) / porBloco);
  const partes = await Promise.all(
    Array.from({ length: ultimo - primeiro + 1 }, (_, i) => bloco(prefixo, primeiro + i)),
  );
  const ini = inicio - primeiro * porBloco;
  if (partes.length === 1) return partes[0]!.subarray(ini, ini + tamanho);
  const saida = new Uint8Array(tamanho);
  let escrito = 0;
  partes.forEach((p, i) => {
    const pedaco = p.subarray(i === 0 ? ini : 0, i === partes.length - 1 ? inicio + tamanho - ultimo * porBloco : undefined);
    saida.set(pedaco, escrito);
    escrito += pedaco.length;
  });
  if (escrito !== tamanho) throw new Error(`${prefixo}: arquivo menor que o esperado`);
  return saida;
}

export type Trecho = { dv: number; n: number; linha: number; o: number; z: number };

/** Onde estão, no arquivo da UF, as empresas de um município nas divisões pedidas (todas, se vazio). */
export function trechosDoMunicipio(m: Municipio, divisoes?: ReadonlySet<number>): Trecho[] {
  if (!m.l) return [];
  let linha = m.l.l;
  let o = m.l.o;
  const saida: Trecho[] = [];
  m.l.d.forEach((dv, i) => {
    const n = m.l!.n[i]!;
    const z = m.l!.z[i]!;
    if (!divisoes?.size || divisoes.has(dv)) saida.push({ dv, n, linha, o, z });
    linha += n;
    o += z;
  });
  return saida;
}

export async function segmento(uf: string, t: Trecho): Promise<Segmento> {
  const { bloco: tamanho, bytes_por_linha: bytes = BYTES_POR_LINHA } = await brasil();
  const z = await trecho(`l/${uf}`, t.o, t.z, tamanho);
  return abrirSegmento(unzlibSync(z, { out: new Uint8Array(t.n * bytes) }), t.n, t.linha, bytes);
}

/** Gravado pelo build ao lado dos dados; não existe no servidor de desenvolvimento. */
export const exemploPronto = <T,>() => arquivo<T>("exemplo.json");

/** Solta da memória os arquivos já usados. Só o build precisa, porque passa por todas as cidades. */
export function esquecer(comeco: string) {
  for (const chave of pedidos.keys()) if (chave.startsWith(comeco)) pedidos.delete(chave);
}
