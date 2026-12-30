import * as esbuild from "esbuild";
import { mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });
await esbuild.build({
  entryPoints: ["src/index.js"],
  bundle: true,
  format: "esm",
  outfile: "dist/worker.mjs",
  platform: "browser",
  target: "es2022",
  conditions: ["worker", "browser"],
  mainFields: ["module", "main"],
  logLevel: "info",
});
console.log("wrote dist/worker.mjs");
