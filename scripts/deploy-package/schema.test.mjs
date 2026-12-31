import assert from "node:assert/strict";
import { colunasDoPragma, schemaDesatualizado } from "./deploy.mjs";

assert.deepEqual(
  colunasDoPragma(JSON.stringify([{ results: [{ name: "id" }, { name: "etiquetas" }] }])),
  ["id", "etiquetas"],
);

assert.equal(
  schemaDesatualizado({
    versaoGravada: "",
    esperada: "geomarket-schema-3",
    colunasPorTabela: {},
  }),
  true,
);

assert.equal(
  schemaDesatualizado({
    versaoGravada: "geomarket-schema-2",
    esperada: "geomarket-schema-3",
    colunasPorTabela: {
      pedido: ["id", "conta_id", "seq", "versao", "itens_json", "etiquetas", "niveis", "qtd", "creditos"],
      sessao: ["token_hash", "conta_id", "expira_em"],
      acesso: ["conta_id", "codigo_hash"],
      conta: ["id", "criada_em"],
      optout: ["cnpj", "pedido_em", "canal"],
      schema_meta: ["versao", "aplicada_em"],
    },
  }),
  true,
);

assert.equal(
  schemaDesatualizado({
    versaoGravada: "geomarket-schema-3",
    esperada: "geomarket-schema-3",
    colunasPorTabela: {
      pedido: ["id", "conta_id", "seq", "versao", "itens_json", "etiquetas", "niveis", "qtd", "creditos"],
      sessao: ["token_hash", "conta_id", "expira_em"],
      acesso: ["conta_id", "codigo_hash"],
      conta: ["id", "criada_em"],
      optout: ["cnpj", "pedido_em", "canal"],
      schema_meta: ["versao", "aplicada_em"],
    },
  }),
  false,
);

// Tabela antiga sem etiquetas → precisa migrar mesmo com versão “certa” gravada à mão.
assert.equal(
  schemaDesatualizado({
    versaoGravada: "geomarket-schema-3",
    esperada: "geomarket-schema-3",
    colunasPorTabela: {
      pedido: ["id", "conta_id", "versao"],
      sessao: ["token_hash", "conta_id", "expira_em"],
      acesso: ["conta_id", "codigo_hash"],
      conta: ["id", "criada_em"],
      optout: ["cnpj", "pedido_em", "canal"],
      schema_meta: ["versao", "aplicada_em"],
    },
  }),
  true,
);

console.log("schema.test.mjs OK");
