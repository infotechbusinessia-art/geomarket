/**
 * Prepara o banco local e os segredos de teste para `pnpm dev:api`.
 * O código do admin vale um login: rode de novo para gerar outro.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const api = new URL("../apps/api/", import.meta.url);
const carga = new URL("../data/private/2026-11-real/", import.meta.url);

if (!existsSync(new URL("carga.sql", carga))) {
  console.error("Falta a carga privada. Gere com: PYTHONPATH=. python3 scripts/gerar_dados_site.py");
  process.exit(1);
}

function d1(...args) {
  return execFileSync("npx", ["wrangler", "d1", "execute", "geomarket-db", "--local", "--yes", ...args], {
    cwd: api,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

d1("--file", "schema.sql");
const impressao = readFileSync(new URL("carga.impressao", carga), "utf8").trim();
if (!d1("--json", "--command", "SELECT impressao FROM carga_aplicada").includes(impressao)) {
  d1("--file", new URL("carga.sql", carga).pathname);
}

const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codigo = Array.from(randomBytes(20), (b) => letras[b % letras.length])
  .join("")
  .replace(/(.{5})(?!$)/g, "$1-");
writeFileSync(
  new URL(".dev.vars", api),
  [
    `MOCK_WEBHOOK_SECRET=${randomBytes(24).toString("hex")}`,
    `ADMIN_BOOTSTRAP_CODE=${codigo}`,
    // Conta "acima do teto": a IA não é chamada, porque localmente o wrangler abriria o login.
    "MOCK_ACCOUNT_AI_NEURONS=10000",
    "",
  ].join("\n"),
  { mode: 0o600 },
);
console.log(`Banco local pronto. Código do admin (um login): ${codigo}`);
