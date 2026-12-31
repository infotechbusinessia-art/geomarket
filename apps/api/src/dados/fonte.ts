import { ErroDeUso, type Env } from "../ambiente.js";
import { brasil } from "./pacote.js";

/** Onde estão os arquivos com contato, sempre cifrados: no próprio deploy ou no repositório privado do GitHub. */
export type Fonte = {
  indice(uf: string): Promise<Uint8Array>;
  /** Trechos do arquivo da UF, na ordem pedida. */
  ler(uf: string, trechos: ReadonlyArray<[inicio: number, tamanho: number]>): Promise<Uint8Array[]>;
};

const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());
const VALIDADE_DO_ENDERECO = 4 * 60_000;
const VALIDADE_DA_LISTA = 10 * 60_000;

/** Arquivos dentro do próprio site. O acesso direto a /privado/ é recusado pelo Worker. */
export function fonteEmbutida(env: Env, versao: string): Fonte {
  const pedir = async (caminho: string) => {
    const r = await env.ASSETS.fetch(`https://geomarket.local/privado/${versao}/${caminho}`);
    if (r.status === 404) throw new SemDados();
    if (!r.ok) throw new Error(`privado/${caminho}: ${r.status}`);
    return bytes(r);
  };
  return {
    indice: (uf) => pedir(`${uf}/indice.bin`),
    async ler(uf, trechos) {
      const { bloco } = await brasil(env);
      const pedidos = new Map<number, Promise<Uint8Array>>();
      const arquivo = (n: number) => {
        if (!pedidos.has(n)) pedidos.set(n, pedir(`${uf}/${n}.bin`));
        return pedidos.get(n)!;
      };
      return Promise.all(
        trechos.map(async ([inicio, tamanho]) => {
          const saida = new Uint8Array(tamanho);
          for (let feito = 0; feito < tamanho; ) {
            const onde = inicio + feito;
            const parte = (await arquivo(Math.floor(onde / bloco))).subarray(onde % bloco, (onde % bloco) + tamanho - feito);
            if (!parte.length) throw new Error(`privado/${uf}: arquivo menor que o índice`);
            saida.set(parte, feito);
            feito += parte.length;
          }
          return saida;
        }),
      );
    },
  };
}

/** Memória da instância: evita perguntar ao GitHub a lista de arquivos e o endereço assinado a cada compra. */
const listas = new Map<string, { ate: number; ids: Map<string, number> }>();
const enderecos = new Map<string, { ate: number; url: string }>();

/** Release `dados-AAAA-MM` do repositório privado, lida em pedaços (Range). */
export function fonteGithub(repo: string, token: string, versao: string, buscar: typeof fetch = fetch): Fonte {
  const api = (caminho: string, extra: RequestInit = {}, aceita = "application/vnd.github+json") =>
    buscar(`https://api.github.com/repos/${repo}${caminho}`, {
      ...extra,
      headers: {
        authorization: `Bearer ${token}`,
        accept: aceita,
        "user-agent": "geomarket-api",
        "x-github-api-version": "2022-11-28",
      },
    });

  async function idDe(nome: string): Promise<number> {
    const chave = `${repo}@${versao}`;
    let lista = listas.get(chave);
    if (!lista || lista.ate < Date.now()) {
      const r = await api(`/releases/tags/dados-${versao}`);
      if (r.status === 404) throw new SemDados();
      if (!r.ok) throw new Error(`GitHub respondeu ${r.status} ao procurar a release`);
      const { id } = (await r.json()) as { id: number };
      const a = await api(`/releases/${id}/assets?per_page=100`);
      if (!a.ok) throw new Error(`GitHub respondeu ${a.status} ao listar os arquivos`);
      const ids = new Map(((await a.json()) as Array<{ name: string; id: number }>).map((x) => [x.name, x.id]));
      // Sem o manifesto, o envio ainda está no meio.
      if (!ids.has("manifesto.json")) throw new SemDados();
      lista = { ate: Date.now() + VALIDADE_DA_LISTA, ids };
      listas.set(chave, lista);
    }
    const id = lista.ids.get(nome);
    if (!id) throw new SemDados();
    return id;
  }

  async function endereco(nome: string): Promise<string> {
    const id = await idDe(nome);
    const chave = `${repo}#${id}`;
    const guardado = enderecos.get(chave);
    if (guardado && guardado.ate > Date.now()) return guardado.url;
    // O redirecionamento é seguido à mão: o endereço assinado não pode receber o token.
    const r = await api(`/releases/assets/${id}`, { redirect: "manual" }, "application/octet-stream");
    const url = r.headers.get("location");
    if (!url) throw new Error(`GitHub respondeu ${r.status} sem endereço do arquivo`);
    enderecos.set(chave, { ate: Date.now() + VALIDADE_DO_ENDERECO, url });
    return url;
  }

  async function baixar(nome: string, faixa?: [number, number]): Promise<Uint8Array> {
    const headers: Record<string, string> = faixa ? { range: `bytes=${faixa[0]}-${faixa[0] + faixa[1] - 1}` } : {};
    const r = await buscar(await endereco(nome), { headers });
    if (r.status !== (faixa ? 206 : 200)) {
      enderecos.clear();
      throw new Error(`arquivo ${nome}: ${r.status}`);
    }
    return bytes(r);
  }

  return {
    indice: (uf) => baixar(`privado-${uf}.indice`),
    ler: (uf, trechos) => Promise.all(trechos.map((t) => baixar(`privado-${uf}.bin`, t))),
  };
}

/** A versão pedida não está nesta fonte. */
export class SemDados extends Error {}

/** Tenta o GitHub quando configurado e, sem ele ou sem a versão lá, os arquivos do deploy. */
export function fonteDe(env: Env, versao: string): Fonte {
  const embutida = fonteEmbutida(env, versao);
  if (!env.GITHUB_DATA_REPO || !env.GITHUB_DATA_TOKEN) return comErroClaro(embutida);
  const github = fonteGithub(env.GITHUB_DATA_REPO, env.GITHUB_DATA_TOKEN, versao);
  const tentar = async <T,>(f: (fonte: Fonte) => Promise<T>) => {
    try {
      return await f(github);
    } catch (erro) {
      if (!(erro instanceof SemDados)) console.error("repositório de dados:", (erro as Error).message);
      return f(embutida);
    }
  };
  return comErroClaro({
    indice: (uf) => tentar((f) => f.indice(uf)),
    ler: (uf, trechos) => tentar((f) => f.ler(uf, trechos)),
  });
}

function comErroClaro(fonte: Fonte): Fonte {
  const traduzir = (erro: unknown): never => {
    if (erro instanceof SemDados) {
      throw new ErroDeUso(
        503,
        "Os contatos deste mês não estão disponíveis agora. Nada foi cobrado; tente de novo mais tarde.",
      );
    }
    throw erro;
  };
  return {
    indice: (uf) => fonte.indice(uf).catch(traduzir),
    ler: (uf, trechos) => fonte.ler(uf, trechos).catch(traduzir),
  };
}
