import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, beforeEach, describe, test } from "node:test";
import { conferirMigracao, listarMigracoes, planoDoSchema, prepararBanco, resultadosDoJson } from "./deploy.mjs";

/* O `wrangler` é trocado por um SQLite real em memória: os SQL são os do pacote e cada chamada fica registrada. */
const repo = new URL("../../", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "geomarket-schema-"));
const volta = process.cwd();
cpSync(join(repo, "apps/api/sql"), join(pasta, "sql"), { recursive: true });
cpSync(join(repo, "apps/api/schema.sql"), join(pasta, "sql/schema.sql"));
writeFileSync(join(pasta, "sql/carga.impressao"), "carga-de-teste\n");
writeFileSync(
  join(pasta, "sql/carga.sql"),
  "INSERT INTO carga_aplicada (id, impressao, versao) VALUES (1, 'carga-de-teste', '2026-11') ON CONFLICT(id) DO UPDATE SET impressao = excluded.impressao;",
);
process.chdir(pasta);
after(() => {
  process.chdir(volta);
  rmSync(pasta, { recursive: true });
});

const ESPERADA = "geomarket-schema-6";
const SCHEMA_4 = readFileSync(join(repo, "fixtures/d1/schema-4.sql"), "utf8");
let arquivos = [];
beforeEach(() => {
  arquivos = [];
  delete process.env.RESET_D1;
});

function wranglerFalso(db) {
  return (args) => {
    const valor = (nome) => args[args.indexOf(nome) + 1];
    if (args.includes("--file")) {
      arquivos.push(valor("--file"));
      db.exec(readFileSync(valor("--file"), "utf8"));
      return "";
    }
    const sql = valor("--command");
    if (!args.includes("--json")) return void db.exec(sql) ?? "";
    return JSON.stringify(sql.split("; ").map((s) => ({ results: db.prepare(s).all(), success: true })));
  };
}
const preparar = (db, onde = "--remote") => prepararBanco(onde, { config: [] }, wranglerFalso(db));
const versao = (db) => db.prepare("SELECT versao FROM schema_meta").get()?.versao;

function banco4() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA_4);
  db.exec(`INSERT INTO schema_meta VALUES (1, 'geomarket-schema-4', 1);
    INSERT INTO conta VALUES ('c1', 'teste:c1', 'Cliente', 'avulso', 10);
    INSERT INTO credito_lote VALUES ('l1', 'c1', 'compra', 500, 321, 9999999999, 'p1');
    INSERT INTO pedido VALUES ('p1', 'c1', 1, '2026-11', 'Padarias', '[]', 'AAAA', 'AA==', 3, 3, 20);`);
  return db;
}
const dados = (db) => ["conta", "credito_lote", "pedido"].map((t) => db.prepare(`SELECT * FROM ${t}`).all());

describe("prepararBanco", () => {
  test("banco vazio é criado na versão do pacote", () => {
    const db = new DatabaseSync(":memory:");
    preparar(db);
    assert.equal(versao(db), ESPERADA);
    assert.deepEqual(arquivos, ["sql/schema.sql", "sql/carga.sql"]);
  });

  test("versão 4 recebe só a migração, mantém contas, saldo e compras, e repetir não faz nada", () => {
    const db = banco4();
    const antes = dados(db);
    preparar(db);
    assert.equal(versao(db), ESPERADA);
    assert.deepEqual(arquivos, ["sql/migracoes/0005_enriquecimento.sql", "sql/migracoes/0006_geo_enriquecimento.sql", "sql/carga.sql"]);
    assert.deepEqual(dados(db), antes);
    arquivos = [];
    preparar(db);
    assert.deepEqual(arquivos, []);
    assert.deepEqual(dados(db), antes);
  });

  test("migração interrompida no meio é retomada", () => {
    const db = banco4();
    db.exec("CREATE TABLE subtipo_correcao (cnpj TEXT PRIMARY KEY, subtipo INTEGER NOT NULL, por TEXT NOT NULL, em INTEGER NOT NULL) WITHOUT ROWID");
    preparar(db);
    assert.equal(versao(db), ESPERADA);
  });

  test("RESET_D1=1 é recusado no banco remoto antes de qualquer comando", () => {
    const db = banco4();
    const antes = dados(db);
    process.env.RESET_D1 = "1";
    assert.throws(() => preparar(db), /não funciona com o banco remoto/);
    assert.deepEqual(arquivos, []);
    assert.deepEqual(dados(db), antes);
    preparar(db, "--local");
    assert.equal(arquivos[0], "sql/reset.sql");
    assert.deepEqual(dados(db), [[], [], []]);
  });

  test("banco que não dá para reconhecer para o deploy sem apagar nada", () => {
    const casos = {
      "sem versão": (db) => db.exec("DELETE FROM schema_meta"),
      "versão antiga": (db) => db.exec("UPDATE schema_meta SET versao = 'geomarket-schema-3'"),
      "versão mais nova": (db) => db.exec("UPDATE schema_meta SET versao = 'geomarket-schema-9'"),
      "coluna faltando": (db) => db.exec("ALTER TABLE pedido DROP COLUMN etiquetas"),
      "diz ser a 5 sem as tabelas dela": (db) => db.exec(`UPDATE schema_meta SET versao = '${ESPERADA}'`),
    };
    for (const [caso, estragar] of Object.entries(casos)) {
      const db = banco4();
      estragar(db);
      const antes = dados(db);
      assert.throws(() => preparar(db), /Nada foi alterado e nada foi apagado/, caso);
      assert.deepEqual(arquivos, [], caso);
      assert.deepEqual(dados(db), antes, caso);
    }
  });

  test("falha de leitura não é confundida com banco vazio", () => {
    for (const saida of ["", "erro de rede", "[]", '[{"error":"x"}]']) assert.throws(() => resultadosDoJson(saida), saida);
    assert.deepEqual(resultadosDoJson('aviso do wrangler\n[{"results":[{"a":1}]}]'), [[{ a: 1 }]]);
  });
});

test("falta de um passo entre as versões para o plano", () => {
  const colunasPorTabela = Object.fromEntries(
    banco4().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map(({ name }) => [name, banco4().prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name)]),
  );
  const r = planoDoSchema({ colunasPorTabela, versaoGravada: "geomarket-schema-4", esperada: "geomarket-schema-6", migracoes: listarMigracoes(["0005_a.sql"]) });
  assert.equal(r.acao, "parar");
  assert.deepEqual(listarMigracoes(["leia.md", "0010_b.sql", "0005_a.sql"]).map((m) => m.numero), [5, 10]);
});

test("migração que apaga ou altera é recusada", () => {
  mkdirSync("sql", { recursive: true });
  for (const { arquivo } of listarMigracoes(["0005_enriquecimento.sql", "0006_geo_enriquecimento.sql"])) conferirMigracao(readFileSync(`sql/migracoes/${arquivo}`, "utf8"));
  for (const sql of ["DROP TABLE conta;", "CREATE TABLE x (a);", "ALTER TABLE conta ADD COLUMN x;", "-- ok\nDELETE FROM conta;"]) {
    assert.throws(() => conferirMigracao(sql), /só CREATE/, sql);
  }
});
