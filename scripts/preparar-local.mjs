/**
 * Prepara o banco local e os segredos de teste para `pnpm dev:api`.
 * O código do admin vale um login: rode de novo para gerar outro.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const api = new URL("../apps/api/", import.meta.url);

execFileSync("npx", ["wrangler", "d1", "execute", "geomarket-db", "--local", "--yes", "--file", "schema.sql"], {
  cwd: api,
  stdio: ["ignore", "ignore", "inherit"],
});

// A chave abre os contatos do pacote usado no build: a do pipeline ou, no pacote de teste, os bytes 0 a 31.
const doPipeline = join(process.env.GEOMARKET_DADOS ?? join(homedir(), "geomarket-dados"), "chave-dos-dados.txt");
const chave = existsSync(doPipeline)
  ? readFileSync(doPipeline, "utf8").trim()
  : Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");

const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codigo = Array.from(randomBytes(20), (b) => letras[b % letras.length])
  .join("")
  .replace(/(.{5})(?!$)/g, "$1-");
writeFileSync(
  new URL(".dev.vars", api),
  [
    `MOCK_WEBHOOK_SECRET=${randomBytes(24).toString("hex")}`,
    `ADMIN_BOOTSTRAP_CODE=${codigo}`,
    `GEOMARKET_DATA_KEY=${chave}`,
    // Conta "acima do teto": a IA não é chamada, porque localmente o wrangler abriria o login.
    "MOCK_ACCOUNT_AI_NEURONS=10000",
    "",
  ].join("\n"),
  { mode: 0o600 },
);
console.log(`Banco local pronto. Código do admin (um login): ${codigo}`);
