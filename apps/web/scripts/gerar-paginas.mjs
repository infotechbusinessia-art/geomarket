// Depois do build: põe os dados no site e escreve um HTML pronto por página, os redirecionamentos dos
// endereços antigos, o sitemap e o robots.txt. Assim nenhuma visita a página gasta requisição do Worker.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { colocarDados } from "./dados.mjs";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(raiz, "dist");
const site = process.env.SITE_URL ?? "https://geomarket-api.infotech-business-ia.workers.dev";

const { versao, pasta, publico, arquivos } = colocarDados(dist);

// As páginas usam as mesmas funções do navegador; aqui o `fetch` lê o disco.
globalThis.fetch = async (url) => {
  const corpo = await readFile(join(dist, String(url))).catch(() => null);
  return corpo ? new Response(corpo) : new Response("", { status: 404 });
};

const { gerarPaginas } = await import(join(raiz, ".ssr", "estatico.js"));
const modelo = readFileSync(join(dist, "index.html"), "utf8");
const escapar = (t) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const urls = [];
const deSp = [];
let paginas = 0;

for await (const p of gerarPaginas()) {
  let html = modelo
    .replace(/<title>.*?<\/title>/, () =>
      [
        `<title>${escapar(p.titulo)}</title>`,
        `<meta name="description" content="${escapar(p.descricao)}" />`,
        p.indexar ? "" : '<meta name="robots" content="noindex" />',
      ].join("\n    "),
    )
    .replace('<div id="root"></div>', () => `<div id="root">${p.corpo}</div>`);
  if (!p.script) html = html.replace(/\s*<(script type="module"[^>]*><\/script>|link rel="modulepreload"[^>]*>)/g, "");
  if (p.exemplo) {
    const json = JSON.stringify(p.exemplo).replace(/</g, "\\u003c");
    html = html.replace("</body>", () => `  <script type="application/json" id="exemplo">${json}</script>\n  </body>`);
    writeFileSync(join(dist, "dados", pasta, "exemplo.json"), JSON.stringify(p.exemplo));
  }
  const destino = join(dist, p.arquivo);
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino, html);
  paginas++;
  if (p.indexar) urls.push(`${site}/${p.arquivo.replace(/(index)?\.html$/, "")}`);
  const cidadeDeSp = /^cidades\/sp\/([a-z0-9-]+)\.html$/.exec(p.arquivo)?.[1];
  if (cidadeDeSp) deSp.push(cidadeDeSp);
}

// Endereços da versão que só tinha São Paulo.
const sp = JSON.parse(readFileSync(join(publico, "uf", "SP.json"), "utf8"));
const codigo = new Map(sp.slug.map((s, i) => [s, sp.ib[i]]));
const redirecionar = [
  "/mercado /buscar 301",
  "/leads /buscar 301",
  "/carteira /creditos 301",
  "/seo /cidades 301",
  "/seo/sp/sao-paulo/food-service /cidades/sp/sao-paulo 301",
  ...deSp.map((s) => `/cidades/${s} /cidades/sp/${s} 301`),
  ...deSp.map((s) => `/seo/sp/mun-${codigo.get(s)}/food-service /cidades/sp/${s} 301`),
];
writeFileSync(join(dist, "_redirects"), `${redirecionar.join("\n")}\n`);

writeFileSync(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join("\n")}\n</urlset>\n`,
);
writeFileSync(
  join(dist, "robots.txt"),
  `User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /v1/\nDisallow: /dados/\nSitemap: ${site}/sitemap.xml\n`,
);
rmSync(join(raiz, ".ssr"), { recursive: true });
console.log(`Dados de ${versao}: ${arquivos} arquivos. ${paginas} páginas, ${urls.length} no sitemap, ${redirecionar.length} redirecionamentos.`);
