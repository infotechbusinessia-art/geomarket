import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const ler = (caminho: string) => readFileSync(new URL(caminho, import.meta.url), "utf8");
const SCHEMA_4 = ler("../../../fixtures/d1/schema-4.sql");
const MIGRACAO = ler("../sql/migracoes/0005_enriquecimento.sql");
const SCHEMA_5 = ler("../schema.sql");

type Sql = InstanceType<typeof DatabaseSync>;
const abrir = (...textos: string[]) => {
  const db = new DatabaseSync(":memory:");
  textos.forEach((t) => db.exec(t));
  return db;
};
const estrutura = (db: Sql) =>
  (db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name").all() as Array<{ sql: string }>).map(
    (x) => ({ ...x, sql: x.sql.replace(/--[^\n]*/g, "").replace(/\s+/g, " ") }),
  );

describe("migração do schema 4 para o 5", () => {
  it("roda duas vezes sem perder nada e chega à mesma estrutura de um banco novo", () => {
    const db = abrir(SCHEMA_4);
    const tabelas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
    // Uma linha em cada tabela antiga, com um valor que caiba em qualquer CHECK.
    db.exec(`PRAGMA foreign_keys = OFF;
      INSERT INTO conta VALUES ('c1', 'teste:c1', 'Cliente', 'avulso', 1);
      INSERT INTO credito_lote VALUES ('l1', 'c1', 'compra', 500, 321, 99, 'p1');
      INSERT INTO ledger VALUES ('g1', 'c1', NULL, 'l1', 500, 'credito', 'pix', 'p1', 'i1', 1);
      INSERT INTO pedido VALUES ('p1', 'c1', 1, '2026-11', 'Padarias', '[]', 'AAAA', 'AA==', 3, 3, 1);
      INSERT INTO conta_email VALUES ('a@b.com', 'c1', 1);
      INSERT INTO optout VALUES ('00000000000191', 'tudo', 1, 'portal');
      INSERT INTO admin_auditoria (em, por, acao) VALUES (1, 'dono', 'cotas');`);
    const foto = () => tabelas.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()]);
    const antes = foto();
    db.exec(MIGRACAO);
    db.exec(MIGRACAO);
    expect(foto()).toEqual(antes);
    expect(estrutura(db)).toEqual(estrutura(abrir(SCHEMA_5)));
  });

  it("aplicar a migração ou o schema de novo sobre a versão 5 não muda nada", () => {
    const db = abrir(SCHEMA_5);
    db.exec("INSERT INTO subtipo_correcao VALUES ('00000000000191', 2, 'dono', 1)");
    const antes = estrutura(db);
    db.exec(MIGRACAO);
    db.exec(SCHEMA_5);
    expect(estrutura(db)).toEqual(antes);
    expect(db.prepare("SELECT COUNT(*) AS n FROM subtipo_correcao").get()).toEqual({ n: 1 });
  });
});
