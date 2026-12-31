import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { comIdentificadores, conferirConfig, gerarCodigo } from "./deploy-package/deploy.mjs";

const config = readFileSync(new URL("../apps/api/wrangler.toml", import.meta.url), "utf8");

test("a configuração do Worker só usa recursos geomarket-", () => {
  assert.deepEqual(
    conferirConfig(config).map((r) => r.nome),
    ["geomarket-api", "geomarket-db"],
  );
});

test("o deploy recusa qualquer coisa fora do combinado", () => {
  const recusadas = {
    "outro nome": config.replace('"geomarket-api"', '"investx-app"'),
    "nome protegido com prefixo": config.replace('"geomarket-api"', '"geomarket-einstein"'),
    "outro banco": config.replace('"geomarket-db"', '"clientes"'),
    "rota própria": config.replace("workers_dev = true", 'workers_dev = true\nroutes = ["exemplo.com/*"]'),
    "sem workers.dev": config.replace("workers_dev = true", "workers_dev = false"),
    cron: `${config}\n[triggers]\ncrons = ["*/5 * * * *"]`,
    "segundo kv": `${config}\n[[kv_namespaces]]\nbinding = "KV"\nid = "x"`,
    "kv de outro projeto": config.replace(/^id = "[^"]+"/m, 'id = "0123456789abcdef0123456789abcdef"'),
    "kv com outro binding": config.replace('binding = "KV"', 'binding = "CACHE"'),
    r2: `${config}\n[[r2_buckets]]\nbinding = "B"\nbucket_name = "geomarket-x"`,
  };
  for (const [caso, texto] of Object.entries(recusadas)) {
    assert.notEqual(texto, config, caso);
    assert.throws(() => conferirConfig(texto), caso);
  }
});

test("os identificadores do D1 e do KV entram cada um no seu lugar", () => {
  for (const nome of ["wrangler.toml", "wrangler.staging.toml"]) {
    const base = readFileSync(new URL(`../apps/api/${nome}`, import.meta.url), "utf8");
    const pronto = comIdentificadores(base, "banco-1", "kv-1");
    assert.match(pronto, /^database_id = "banco-1"$/m);
    assert.match(pronto, /^id = "kv-1"$/m);
    assert.match(pronto, /^preview_id = "kv-1"$/m);
    assert.doesNotMatch(pronto, /0{8}-/);
  }
});

test("o código do admin é longo e não se repete", () => {
  assert.match(gerarCodigo(), /^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$/);
  assert.notEqual(gerarCodigo(), gerarCodigo());
});
