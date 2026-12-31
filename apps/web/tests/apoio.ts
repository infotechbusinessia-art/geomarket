import { readFileSync } from "node:fs";

const raiz = new URL("../../../fixtures/pacote/", import.meta.url);

/** Serve os arquivos do pacote de teste no lugar da rede. */
export function servirPacote(): void {
  globalThis.fetch = (async (url: string) => {
    try {
      return new Response(readFileSync(new URL(String(url).slice(1), raiz)));
    } catch {
      return new Response("não achado", { status: 404 });
    }
  }) as typeof fetch;
}
