import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const worker = process.env.WORKER ?? "http://127.0.0.1:8787";

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4173,
    proxy: { "/v1": worker, "/api": worker, "/dados": worker },
  },
  // Fonte embutida em data: seria barrada pela Content-Security-Policy.
  build: { emptyOutDir: true, copyPublicDir: !isSsrBuild, assetsInlineLimit: 0 },
  ssr: { noExternal: true },
}));
