// Depois do build: escreve um HTML pronto por página, os redirecionamentos dos endereços
// antigos, o sitemap e o robots.txt. Assim nenhuma visita a página gasta requisição do Worker.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(raiz, "dist");
const site = process.env.SITE_URL ?? "https://geomarket-api.infotech-business-ia.workers.dev";
const ler = (nome) => JSON.parse(readFileSync(join(dist, "dados", nome), "utf8"));

const { gerarPaginas } = await import(join(raiz, ".ssr", "estatico.js"));
const contagens = ler("contagens.json");
const paginas = gerarPaginas(contagens, ler("bairros.json"), ler("mapa-sp.json"));

const modelo = readFileSync(join(dist, "index.html"), "utf8");
const escapar = (t) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

for (const p of paginas) {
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
  const destino = join(dist, p.arquivo);
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino, html);
}

const comPagina = new Set(paginas.map((p) => p.arquivo));
const antigos = Object.entries(contagens.cidades)
  .filter(([, [, slug]]) => comPagina.has(`cidades/${slug}.html`))
  .map(([codigo, [, slug]]) => `/seo/sp/mun-${codigo}/food-service /cidades/${slug} 301`);
writeFileSync(
  join(dist, "_redirects"),
  [
    "/mercado /buscar 301",
    "/leads /buscar 301",
    "/carteira /creditos 301",
    "/seo /cidades 301",
    "/seo/sp/sao-paulo/food-service /cidades/sao-paulo 301",
    ...antigos,
  ].join("\n") + "\n",
);

const urls = paginas
  .filter((p) => p.indexar)
  .map((p) => `  <url><loc>${site}/${p.arquivo.replace(/(index)?\.html$/, "")}</loc></url>`);
writeFileSync(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
);
writeFileSync(
  join(dist, "robots.txt"),
  `User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /v1/\nSitemap: ${site}/sitemap.xml\n`,
);
rmSync(join(raiz, ".ssr"), { recursive: true });
console.log(`${paginas.length} páginas, ${urls.length} no sitemap, ${antigos.length} redirecionamentos por município`);
