#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const r = spawnSync("node", ["scripts/predeploy_geomarket.mjs"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, CF_API_TOKEN: "", CF_ACCOUNT_ID: "" },
});
if (r.status !== 0) {
  console.error(r.stdout, r.stderr);
  process.exit(1);
}
if (!r.stdout.includes("geomarket-api")) {
  console.error("FAIL: dry-run não listou geomarket-api");
  process.exit(1);
}
if (r.stdout.includes("CF_API_TOKEN: (presente") && process.env.CF_API_TOKEN) {
  // se alguém exportou token, o script não deve imprimir o valor
  if (r.stdout.includes(process.env.CF_API_TOKEN)) {
    console.error("FAIL: token vazou no log");
    process.exit(1);
  }
}
console.log("OK predeploy dry-run");
