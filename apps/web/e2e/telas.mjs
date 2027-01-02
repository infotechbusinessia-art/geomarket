// Confere todas as telas em cinco larguras: sem rolagem lateral, sem falha séria de acessibilidade e sem erro no console.
//   pnpm --filter @infotech/web build && pnpm --filter @infotech/web telas [parte do nome] [pasta das fotos]
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { subir } from "./servidor.mjs";

const [filtro = "", fotos = "/tmp/geomarket-telas"] = process.argv.slice(2);
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const LARGURAS = [[360, 800], [412, 915], [768, 1024], [1280, 800], [1536, 864]];
const JUNTAS = 6;
/** O pacote de exemplo não traz os azulejos do mapa, e o fundo de fora é barrado de propósito. */
const ESPERADO = /Failed to load resource|openfreemap|ERR_FAILED|\/(areas|pontos)\/[\w/]+\.bin: 404/;

const servidor = await subir();
const { url, apoio } = servidor;
mkdirSync(fotos, { recursive: true });

/** Cookies de uma conta que comprou e da sessão do admin. */
async function entrar(passos) {
  const potes = new Map();
  const saidas = [];
  for (const [rota, corpo] of passos) {
    const r = await fetch(url + rota, { method: "POST", headers: { "content-type": "application/json", cookie: [...potes].map((x) => x.join("=")).join("; ") }, body: JSON.stringify(corpo) });
    for (const c of r.headers.getSetCookie()) potes.set(...c.split(";")[0].split(/=(.*)/s).slice(0, 2));
    if (!r.ok) throw new Error(`${rota}: ${r.status} ${await r.text()}`);
    saidas.push(await r.json());
  }
  return { cookies: [...potes].map(([name, value]) => ({ name, value, url, secure: true })), saidas };
}
const compra = await entrar([["/v1/compras", apoio.pedido([apoio.item([1, 3, 6, 11, 14], "vertical")], "telas-compra-1")]]);
const admin = await entrar([["/api/admin/entrar", servidor.admin]]);
const idCompra = compra.saidas[0].compra.id;
const CARRINHO = JSON.stringify({ versao: apoio.VERSAO, lotes: [
  { id: "a", uf: "SP", nome: "Quem compra queijos · Campinas, SP", busca: "uf=SP&cidade=3509502&vendo=queijos", nivel: "vertical", linhas: apoio.item([20, 21, 22, 30, 31]).linhas, qtd: 5, creditos: 40 },
  { id: "b", uf: "SP", nome: "Pizzaria · São Paulo, SP", busca: "", nivel: "essencial", linhas: apoio.item([150, 151]).linhas, qtd: 2, creditos: 2 },
] });
const CAMPINAS = "uf=SP&cidade=3509502&vendo=queijos";
const clicar = (nome) => (p) => p.getByRole("button", { name: nome }).first().click();

/** nome, endereço, o que precisa aparecer, sessão e o que fazer antes da foto. */
const TELAS = [
  ["inicio", "/", "h1"],
  ["buscar-comeco", "/buscar?uf=SP&ver=lista", ".comeco"],
  ["buscar-estado", "/buscar", ".leaflet-container"],
  ["buscar-lista", `/buscar?${CAMPINAS}&ver=lista`, ".empresa .pontuacao"],
  ["buscar-mapa", `/buscar?${CAMPINAS}&ver=mapa`, ".leaflet-container"],
  ["buscar-mercado", `/buscar?${CAMPINAS}&ver=mercado`, ".mercado"],
  ["buscar-filtros", `/buscar?${CAMPINAS}&cardapio=1&porte=1.2&sub=pizzaria.padaria_confeitaria`, ".busca-atalhos", "", async (p) => {
    await p.locator(".abrir-filtros").click();
    await p.locator(".tipos-grupos button").first().click();
    await p.locator(".tipos-achados .marcar").first().waitFor();
  }],
  ["buscar-levar", `/buscar?${CAMPINAS}&ver=lista`, ".empresa .pontuacao", "", async (p) => {
    await p.getByRole("button", { name: /^Todas/ }).click();
    await p.getByRole("button", { name: "Levar", exact: true }).click();
    await p.locator(".niveis").waitFor();
  }],
  ["buscar-vazio", "/buscar?uf=SP&cidade=3509502&vendo=queijos&sub=academia&ver=lista", ".estado"],
  ["perfil", `/buscar?${CAMPINAS}&empresa=SP.3509502.14`, ".perfil .fatores", "compra"],
  ["perfil-fechado", `/buscar?${CAMPINAS}&empresa=SP.3509502.17`, ".perfil .fatores"],
  ["perfil-individual", "/empresa?q=SP.3509502.4", ".perfil .nota-atencao"],
  ["empresa-comprada", "/empresa?q=SP.3509502.14", ".contatos-lista", "compra"],
  ["listas", "/listas", "h1", "compra"],
  ["compras", "/compras", "h1", "compra"],
  ["compra", `/compras?id=${idCompra}`, ".leads .lead", "compra", async (p) => {
    await p.locator(".leads .lead select").first().selectOption("em_contato");
    await p.locator(".leads-marca input").nth(1).check();
  }],
  ["compra-exportar", `/compras?id=${idCompra}&nova=1`, ".leads .lead", "compra", async (p) => {
    await p.getByRole("button", { name: "Exportar" }).first().click();
    await p.locator(".formatos").waitFor();
  }],
  ["carrinho", "/carrinho", ".itens", "compra", null, { "geomarket:carrinho:2": CARRINHO }],
  ["carrinho-vazio", "/carrinho", ".estado"],
  ["creditos", "/creditos", ".pacotes", "compra"],
  ["minha-base", "/minha-base", ".soltar"],
  ["minha-base-pronta", "/minha-base", ".caminhos", "compra", null, { "geomarket:minha-base:2": JSON.stringify({ versao: apoio.VERSAO, nome: "clientes.xlsx", validos: 12, etiquetas: "", ufs: { SP: { n: 4, linhas: apoio.item([40, 41, 42, 43]).linhas }, RJ: { n: 0, linhas: "" } } }) }],
  ["consultor", "/consultor", "h1"],
  ["conta", "/conta", "h1", "compra"],
  ["ajuda", "/ajuda", ".duvidas"],
  ["termos", "/termos", "h1"],
  ["privacidade", "/privacidade", "h1"],
  ["nao-encontrada", "/nada-aqui", "h1"],
  ["cidade", "/cidades/sp/campinas", "h1"],
  ["admin-entrada", "/admin", ".entrada"],
  ["admin-negocio", "/admin", ".numeros", "admin"],
  ["admin-base", "/admin", ".numeros", "admin", clicar("Base")],
  ["admin-robos", "/admin", ".numeros", "admin", clicar("Robôs")],
  ["admin-saude", "/admin", ".numeros", "admin", clicar("Saúde")],
  ["admin-empresas", "/admin?aba=empresas", ".admin-empresas", "admin"],
  ["admin-empresa", "/admin?aba=empresas&cnpj=20000036000182", ".linha-do-tempo", "admin"],
  ["admin-revisar", "/admin?aba=empresas&revisar=1", ".tabela-cartoes", "admin", async (p) => {
    await p.locator(".tabela-cartoes .ligacao").first().click();
    await p.locator(".tipo-admin .candidatos, .tipo-admin select").first().waitFor();
  }],
  ["admin-filtros", "/admin?aba=empresas&frente=C&estado=achou", ".tabela-cartoes", "admin", (p) => p.locator(".tabela-cartoes tbody tr").nth(1).scrollIntoViewIfNeeded()],
  ["admin-detalhe-frentes", "/admin?aba=empresas&cnpj=20000036000182", ".linha-do-tempo", "admin", (p) => p.locator(".linha-do-tempo li").nth(2).scrollIntoViewIfNeeded()],
  ["admin-execucoes", "/admin?aba=robos", ".execucoes", "admin", async (p) => {
    await p.locator(".execucoes summary").first().click();
    await p.locator(".frentes-execucao").first().scrollIntoViewIfNeeded();
  }],
  ["admin-auditoria", "/admin?aba=auditoria", ".auditoria", "admin"],
];

const navegador = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const falhas = [];
const SESSOES = { compra: compra.cookies, admin: admin.cookies };

async function conferir([nome, caminho, espera, sessao, antes, guardado], [largura, altura]) {
  const onde = `${nome} ${largura}`;
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, hasTouch: largura < 900, reducedMotion: "reduce", locale: "pt-BR", bypassCSP: false });
  try {
    // Nada sai da máquina: fonte do mapa e qualquer outro endereço ficam de fora.
    await ctx.route((u) => u.origin !== url, (r) => r.abort());
    if (SESSOES[sessao]) await ctx.addCookies(SESSOES[sessao]);
    if (guardado) await ctx.addInitScript((g) => Object.entries(g).forEach(([k, v]) => localStorage.setItem(k, v)), guardado);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => falhas.push(`${onde}: erro ${e.message}`));
    p.on("console", (m) => m.type() === "error" && !ESPERADO.test(m.text()) && falhas.push(`${onde}: console ${m.text().slice(0, 200)}`));
    await p.goto(url + caminho);
    await p.locator(espera).first().waitFor({ state: nome.startsWith("buscar-m") ? "attached" : "visible", timeout: 10_000 });
    if (antes) await antes(p);
    await p.waitForLoadState("networkidle");
    await p.screenshot({ path: `${fotos}/${nome}-${largura}.png`, fullPage: false });
    const sobra = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= w) return null;
      const el = [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1 && getComputedStyle(e).position !== "fixed").at(-1);
      return `${document.documentElement.scrollWidth - w}px além, por ${el?.tagName}.${el?.className}`;
    });
    if (sobra) falhas.push(`${onde}: rolagem lateral de ${sobra}`);
    const pequenos = largura < 900 ? await p.evaluate(() => [...document.querySelectorAll("button, select, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file])")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height < 30 && !e.closest(".empresa, .leaflet-container") && getComputedStyle(e).visibility !== "hidden"; }).map((e) => `${e.className || e.tagName}:${Math.round(e.getBoundingClientRect().height)}`)) : [];
    if (pequenos.length) falhas.push(`${onde}: alvo de toque baixo ${[...new Set(pequenos)].slice(0, 4).join(", ")}`);
    await p.evaluate(axe);
    const graves = await p.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ["violations"], runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
      return r.violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`);
    });
    for (const g of graves) falhas.push(`${onde}: axe ${g}`);
  } catch (e) {
    falhas.push(`${onde}: ${e.message.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    await ctx.close();
  }
}

const inicio = Date.now();
const fila = TELAS.filter(([n]) => filtro.split(",").some((f) => n.includes(f))).flatMap((t) => LARGURAS.map((l) => [t, l]));
const total = fila.length;
await Promise.all(Array.from({ length: JUNTAS }, async () => {
  while (fila.length) await conferir(...fila.shift());
}));
await navegador.close();
await servidor.fechar();
const unicas = [...new Set(falhas)].sort();
unicas.forEach((f) => console.log("FALHA", f.replace(/\n\s+at .*/s, "")));
console.log(`${total} conferências, ${unicas.length} falhas, ${Math.round((Date.now() - inicio) / 1000)} s. Fotos em ${fotos}`);
process.exit(falhas.length ? 1 : 0);
