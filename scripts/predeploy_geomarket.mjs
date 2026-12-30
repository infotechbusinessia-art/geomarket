#!/usr/bin/env node
/**
 * Pré-deploy dry-run do Geo Market.
 *
 * - Lista exatamente quais recursos serão criados/alterados
 * - FALHA se qualquer nome não tiver o prefixo geomarket-
 * - Nunca lista/altera/apaga recursos fora do prefixo
 * - Nada de DNS, Zone, Pages, Access nem Billing
 * - Token só via env CF_API_TOKEN no comando — nunca gravado em arquivo nem logado
 *
 * Uso:
 *   CF_API_TOKEN=... CF_ACCOUNT_ID=... node scripts/predeploy_geomarket.mjs
 *   CF_API_TOKEN=... CF_ACCOUNT_ID=... node scripts/predeploy_geomarket.mjs --apply  # só após dry-run ok
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const PREFIX = "geomarket-";
const FORBIDDEN_SCOPES = ["dns", "zone", "pages", "access", "billing", "accountsettings"];

function maskToken(t) {
  if (!t) return "(ausente)";
  return `(presente, ${t.length} chars — valor omitido)`;
}

function parseTomlNames(tomlText) {
  const resources = [];
  const nameMatch = tomlText.match(/^\s*name\s*=\s*"([^"]+)"/m);
  if (nameMatch) resources.push({ kind: "worker", name: nameMatch[1], action: "put" });

  const d1 = [...tomlText.matchAll(/database_name\s*=\s*"([^"]+)"/g)];
  for (const m of d1) resources.push({ kind: "d1", name: m[1], action: "ensure" });

  const r2 = [...tomlText.matchAll(/bucket_name\s*=\s*"([^"]+)"/g)];
  for (const m of r2) resources.push({ kind: "r2", name: m[1], action: "ensure" });

  // KV não tem nome legível no toml (só id) — declaramos o nome canônico
  if (/\[\[kv_namespaces\]\]/.test(tomlText)) {
    resources.push({ kind: "kv", name: "geomarket-kv", action: "ensure", note: "criar namespace com este título" });
  }

  const queues = [...tomlText.matchAll(/queue\s*=\s*"([^"]+)"/g)];
  for (const m of queues) resources.push({ kind: "queue", name: m[1], action: "ensure" });

  return resources;
}

function assertPrefix(resources) {
  const bad = resources.filter((r) => !r.name.startsWith(PREFIX));
  return bad;
}

async function cfFetch(accountId, token, path) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`;
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`CF API ${res.status} em ${path} (detalhe omitido)`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function printPlan(resources) {
  console.log("=== Geo Market pré-deploy dry-run ===");
  console.log(`Prefixo obrigatório: ${PREFIX}`);
  console.log("Escopos proibidos neste fluxo:", FORBIDDEN_SCOPES.join(", "));
  console.log("");
  console.log("Recursos planejados (somente geomarket-*):");
  for (const r of resources) {
    console.log(`  - [${r.action}] ${r.kind}: ${r.name}${r.note ? ` (${r.note})` : ""}`);
  }
  console.log("");
  console.log("Não será tocado: DNS, Zone, Pages, Access, Billing, nem qualquer recurso sem prefixo.");
}

async function main() {
  const apply = process.argv.includes("--apply");
  const token = process.env.CF_API_TOKEN || "";
  const accountId = process.env.CF_ACCOUNT_ID || "";

  // Nunca logar o token
  console.log("CF_API_TOKEN:", maskToken(token));
  console.log("CF_ACCOUNT_ID:", accountId ? "(presente)" : "(ausente — dry-run local do wrangler.toml)");

  const tomlPath = resolve(ROOT, "apps/api/wrangler.toml");
  if (!existsSync(tomlPath)) {
    console.error("FAIL: apps/api/wrangler.toml ausente");
    process.exit(2);
  }
  const toml = readFileSync(tomlPath, "utf8");
  const resources = parseTomlNames(toml);
  const bad = assertPrefix(resources);
  printPlan(resources);

  if (bad.length) {
    console.error("FAIL: recursos sem prefixo geomarket-:");
    for (const b of bad) console.error(`  - ${b.kind}: ${b.name}`);
    process.exit(1);
  }

  // Valida crons >= 15 min se declarados
  const cronMatches = [...toml.matchAll(/crons\s*=\s*\[([^\]]*)\]/gs)];
  for (const block of cronMatches) {
    const exprs = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const expr of exprs) {
      // rejeita */N com N < 15 em campo de minutos
      const parts = expr.trim().split(/\s+/);
      if (parts[0]?.startsWith("*/")) {
        const n = Number(parts[0].slice(2));
        if (Number.isFinite(n) && n < 15) {
          console.error(`FAIL: cron "${expr}" tem intervalo < 15 minutos`);
          process.exit(1);
        }
      }
    }
  }

  if (!token || !accountId) {
    console.log("OK dry-run local (toml). Para checar a conta, rode com CF_API_TOKEN e CF_ACCOUNT_ID.");
    if (apply) {
      console.error("FAIL: --apply exige CF_API_TOKEN e CF_ACCOUNT_ID");
      process.exit(1);
    }
    process.exit(0);
  }

  // Lista APENAS recursos com prefixo (filtra client-side; nunca age fora)
  try {
    const workers = await cfFetch(accountId, token, "/workers/scripts");
    const ours = (workers.result || []).filter((w) => String(w.id || w.name || "").startsWith(PREFIX));
    console.log("Workers existentes com prefixo:", ours.map((w) => w.id || w.name).join(", ") || "(nenhum)");
  } catch (err) {
    console.error("FAIL ao listar workers (permissão Workers Scripts?):", err.message);
    process.exit(1);
  }

  try {
    const d1 = await cfFetch(accountId, token, "/d1/database");
    const ours = (d1.result || []).filter((d) => String(d.name || "").startsWith(PREFIX));
    const foreign = (d1.result || []).filter((d) => !String(d.name || "").startsWith(PREFIX));
    console.log("D1 geomarket-*:", ours.map((d) => d.name).join(", ") || "(nenhum)");
    console.log(`D1 fora do prefixo visíveis na conta: ${foreign.length} (não serão alterados)`);
  } catch (err) {
    console.error("FAIL ao listar D1:", err.message);
    process.exit(1);
  }

  if (!apply) {
    console.log("OK dry-run. Deploy só depois deste check. Rode com --apply para criar/atualizar SOMENTE geomarket-*.");
    process.exit(0);
  }

  console.log("APPLY: execute wrangler a partir de apps/api (token só no ambiente):");
  console.log("  cd apps/api && npx wrangler deploy");
  console.log("Este script não grava token e não chama Pages/DNS/Zone/Access/Billing.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err.message);
  process.exit(1);
});
