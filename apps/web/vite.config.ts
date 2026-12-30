import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const publicDataDir = path.resolve(rootDir, "../../data/public");

function servePublicData(): Plugin {
  return {
    name: "serve-public-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res, next) => {
        const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
        const rel = decodeURIComponent(urlPath.replace(/^\/+/, ""));
        const filePath = path.join(publicDataDir, rel);
        if (!filePath.startsWith(publicDataDir)) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }
        fs.stat(filePath, (err, stat) => {
          if (err || !stat.isFile()) {
            next();
            return;
          }
          const ext = path.extname(filePath).toLowerCase();
          if (ext === ".json") res.setHeader("Content-Type", "application/json; charset=utf-8");
          else if (ext === ".html") res.setHeader("Content-Type", "text/html; charset=utf-8");
          else if (ext === ".gz") res.setHeader("Content-Type", "application/gzip");
          fs.createReadStream(filePath).pipe(res);
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), servePublicData()],
  publicDir: "public",
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    fs: {
      allow: [rootDir, publicDataDir, path.resolve(rootDir, "../../packages")],
    },
    proxy: {
      "/v1": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});