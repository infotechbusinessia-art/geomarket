import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/ambiente.js";
import type { Banco, Consulta, Resultado } from "../src/db/types.js";
import { criarApp } from "../src/index.js";
import { LimitePorMinuto } from "../src/limite.js";

const { DatabaseSync: Sqlite } = process.getBuiltinModule("node:sqlite");
const arquivo = (caminho: string) => readFileSync(new URL(caminho, import.meta.url).pathname, "utf8");

const SCHEMA = arquivo("../schema.sql");
const CONTAGENS = arquivo("../../web/public/dados/contagens.json");
const METRICAS = arquivo("../../../fixtures/admin/metrics-2026-11-real.json");

/** Empresas de teste: CNPJs fictícios com dígito válido, no formato da carga real. */
const LEADS = [
  { id: 1, cnpj: "11222333000181", cidade: 7107, nome: "São Paulo", cnae: "5611201", tel: "1133334444", email: "a@a.com" },
  { id: 2, cnpj: "11444777000161", cidade: 7107, nome: "São Paulo", cnae: "5611203", tel: "", email: "b@b.com" },
  { id: 3, cnpj: "19131243000197", cidade: 6291, nome: "Campinas", cnae: "5611201", tel: "", email: "" },
  { id: 4, cnpj: "00000000000191", cidade: 6291, nome: "Campinas", cnae: "5611201", tel: "", email: "", ei: 1 },
  { id: 5, cnpj: "33000167000101", cidade: 6291, nome: "Campinas", cnae: "4711302", tel: "1932323232", email: "" },
];

export function criarBanco(): Banco & { sql: DatabaseSync } {
  const sql = new Sqlite(":memory:");
  sql.exec(SCHEMA);
  sql.exec(`
    CREATE TABLE vitrine_lead (lead_id INTEGER PRIMARY KEY, cnpj_mascara TEXT, nome_mascara TEXT, uf TEXT,
      municipio INTEGER, cidade TEXT, bairro TEXT, cnae TEXT, atividade TEXT, divisao TEXT, porte TEXT, abertura TEXT,
      pessoa_natural INTEGER, tem_telefone INTEGER, tem_email INTEGER, oculto INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE entrega_lead (lead_id INTEGER PRIMARY KEY, cnpj TEXT UNIQUE, razao TEXT, fantasia TEXT,
      telefone TEXT, email TEXT, logradouro TEXT, numero TEXT, cep TEXT);
  `);
  for (const l of LEADS) {
    sql
      .prepare("INSERT INTO vitrine_lead VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)")
      .run(
        l.id, `${l.cnpj.slice(0, 2)}.•••`, "NOM•••", "SP", l.cidade, l.nome, "CENTRO", l.cnae,
        l.cnae === "4711302" ? "Supermercados" : "Restaurantes e similares", l.cnae.slice(0, 2), "01", "20010203",
        l.ei ?? 0, l.tel ? 1 : 0, l.email ? 1 : 0,
      );
    sql
      .prepare("INSERT INTO entrega_lead VALUES (?,?,?,?,?,?,?,?,?)")
      .run(l.id, l.cnpj, l.ei ? "EMPRESARIO INDIVIDUAL" : `EMPRESA ${l.id} LTDA`, null, l.tel || null, l.email || null, "RUA A", l.ei ? null : "10", "13000");
  }
  sql
    .prepare("INSERT INTO metrica_carga VALUES ('2026-11-real', '2026-11', '2026-12-31', ?)")
    .run(METRICAS);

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

export function montar(extra: Partial<Env> = {}) {
  const banco = criarBanco();
  const env: Env = {
    DB: banco,
    ASSETS: {
      fetch: async (url) =>
        url.endsWith("contagens.json")
          ? new Response(CONTAGENS)
          : new Response("<h1>Página não encontrada</h1>"),
    },
    ENVIRONMENT: "production",
    MOCK_WEBHOOK_SECRET: "segredo-de-teste",
    DATA_VERSION: "2026-11-real",
    ADMIN_EMAILS: EMAIL_ADMIN,
    ADMIN_BOOTSTRAP_CODE: CODIGO_ADMIN,
    PUBLIC_RATE_LIMIT_PER_MIN: "1000",
    ...extra,
  };
  const app = criarApp({ limite: new LimitePorMinuto() });

  /** Um navegador: guarda os cookies que recebe. */
  const navegador = () => {
    const cookies = new Map<string, string>();
    return async (caminho: string, corpo?: unknown, headers: Record<string, string> = {}) => {
      const r = await app.request(
        `https://geomarket.teste${caminho}`,
        {
          method: corpo === undefined ? "GET" : "POST",
          headers: {
            cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
            "sec-fetch-site": "same-origin",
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
  };
  return { banco, env, app, navegador, cliente: navegador() };
}

export const itens = (...ids: number[]) => ids.map((lead_id) => ({ lead_id, nivel: "essencial" }));
