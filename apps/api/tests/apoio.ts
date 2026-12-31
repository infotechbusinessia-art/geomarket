import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { compactar, type Celula } from "@infotech/core";
import type { Env } from "../src/ambiente.js";
import type { Banco, Consulta, Resultado } from "../src/db/types.js";
import { criarApp } from "../src/index.js";
import { LimitePorMinuto } from "../src/limite.js";

const { DatabaseSync: Sqlite } = process.getBuiltinModule("node:sqlite");
const arquivo = (caminho: string) => readFileSync(new URL(caminho, import.meta.url).pathname, "utf8");

const SCHEMA = arquivo("../schema.sql");
const PACOTE = new URL("../../../fixtures/pacote", import.meta.url).pathname;

/** O pacote de fixtures/pacote (tests/geomarket/gerar_fixture.py), servido como o binding ASSETS. */
export const arquivos = {
  fetch: async (url: string) => {
    const { pathname } = new URL(url);
    try {
      return new Response(new Uint8Array(readFileSync(PACOTE + pathname)));
    } catch {
      return new Response("<h1>Página não encontrada</h1>", { status: 404 });
    }
  },
};
export const CHAVE = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join("");
export const VERSAO = "2026-11";

export function criarBanco(): Banco & { sql: DatabaseSync } {
  const sql = new Sqlite(":memory:");
  sql.exec(SCHEMA);
  class Instrucao implements Consulta {
    constructor(
      readonly texto: string,
      readonly params: unknown[] = [],
    ) {}
    bind(...params: unknown[]) {
      return new Instrucao(this.texto, params);
    }
    executar<T>(): Resultado<T> {
      const antes = sql.prepare("SELECT total_changes() AS n").get() as { n: number };
      const results = sql.prepare(this.texto).all(...(this.params as string[])) as T[];
      const depois = sql.prepare("SELECT total_changes() AS n").get() as { n: number };
      return { results, meta: { rows_read: results.length, rows_written: depois.n - antes.n } };
    }
    async all<T>() {
      return this.executar<T>();
    }
  }
  return {
    sql,
    prepare: (texto) => new Instrucao(texto),
    async batch<T>(consultas: Consulta[]) {
      sql.exec("BEGIN");
      try {
        const r = consultas.map((q) => (q as Instrucao).executar<T>());
        sql.exec("COMMIT");
        return r;
      } catch (erro) {
        sql.exec("ROLLBACK");
        throw erro;
      }
    },
  };
}

export const CODIGO_ADMIN = "ABCDE-FGHJK-MNPQR-STUVW";
export const EMAIL_ADMIN = "infotech.business.ia@gmail.com";

/** KV em memória para testes (binding geomarket-kv). */
export function criarKv(inicial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(inicial));
  return {
    map,
    async get(key: string, type?: "text" | "json") {
      const v = map.get(key) ?? null;
      if (v == null) return null;
      if (type === "json") {
        try {
          return JSON.parse(v);
        } catch {
          return null;
        }
      }
      return v;
    },
    async put(key: string, value: string) {
      map.set(key, value);
    },
  };
}

export function montar(extra: Partial<Env> = {}) {
  const banco = criarBanco();
  const kv = criarKv();
  const env: Env = {
    DB: banco,
    ASSETS: arquivos,
    KV: kv,
    ENVIRONMENT: "production",
    MOCK_WEBHOOK_SECRET: "segredo-de-teste",
    GEOMARKET_DATA_KEY: CHAVE,
    ADMIN_EMAILS: EMAIL_ADMIN,
    ADMIN_BOOTSTRAP_CODE: CODIGO_ADMIN,
    PUBLIC_RATE_LIMIT_PER_MIN: "1000",
    ...extra,
  };
  if (extra.KV === undefined) env.KV = kv;
  const app = criarApp({ limite: new LimitePorMinuto() });

  /** Um navegador: guarda os cookies que recebe. */
  const navegador = () => {
    const cookies = new Map<string, string>();
    const pedir = async (
      caminho: string,
      corpo?: unknown,
      headers: Record<string, string> = {},
      metodo?: string,
    ) => {
      const method = metodo ?? (corpo === undefined ? "GET" : "POST");
      const r = await app.request(
        `https://geomarket.teste${caminho}`,
        {
          method,
          headers: {
            cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
            "sec-fetch-site": "same-origin",
            ...(corpo !== undefined ? { "content-type": "application/json" } : {}),
            ...headers,
          },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
        },
        env,
      );
      for (const c of r.headers.getSetCookie()) {
        const [nome, valor] = c.split(";")[0]!.split("=") as [string, string];
        cookies.set(nome, valor);
      }
      const texto = await r.clone().text();
      const json = r.headers.get("content-type")?.includes("json") ? JSON.parse(texto) : null;
      return { status: r.status, json, texto, resposta: r };
    };
    return Object.assign(pedir, {
      put: (caminho: string, corpo: unknown, headers: Record<string, string> = {}) =>
        pedir(caminho, corpo, headers, "PUT"),
    });
  };
  return { banco, env, app, navegador, cliente: navegador(), kv };
}

/** Um item do carrinho: linhas de uma UF em um nível. */
export const item = (linhas: number[], nivel = "essencial", uf = "SP") => ({ uf, nivel, linhas: compactar(linhas) });
export const pedido = (itens: unknown[], idem = "compra-0001") => ({ versao: VERSAO, itens, idem, descricao: "Teste" });

type Cliente = ReturnType<ReturnType<typeof montar>["navegador"]>;

/** Baixa a compra inteira, parte por parte, como o site faz. */
export async function baixar(cliente: Cliente, id: string): Promise<{ colunas: string[]; empresas: Celula[][] }> {
  const empresas: Celula[][] = [];
  for (let n = 0; ; n++) {
    const { json } = await cliente(`/v1/compras/${id}/parte?n=${n}`);
    empresas.push(...json.empresas);
    if (n + 1 === json.partes) return { colunas: json.colunas, empresas };
  }
}
