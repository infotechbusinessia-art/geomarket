/**
 * Percorre o portal como cliente e como dono, no celular e no computador, contra `wrangler dev`.
 *
 *   node scripts/preparar-local.mjs
 *   SITE=http://127.0.0.1:8791 pnpm --filter @infotech/web e2e
 *
 * FOTOS=pasta salva as telas. O teste compra, remove empresa e gasta o código do admin,
 * por isso só roda em endereço local.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import readExcel from "read-excel-file/node";

const SITE = process.env.SITE ?? "http://127.0.0.1:8791";
assert.match(new URL(SITE).hostname, /^(127\.0\.0\.1|localhost)$/, "Este teste só roda em endereço local.");
const FOTOS = process.env.FOTOS;
if (FOTOS) mkdirSync(FOTOS, { recursive: true });
const CHROME =
  process.env.CHROME_PATH ??
  ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const codigoAdmin =
  process.env.ADMIN_CODE ??
  readFileSync(new URL("../../api/.dev.vars", import.meta.url), "utf8").match(/ADMIN_BOOTSTRAP_CODE=(.+)/)[1];

/** Campinas, SP — IBGE 3509502. */
const BUSCA = "/buscar?uf=SP&cidade=3509502&vendo=queijos";
const BUSCA_MAPA = `${BUSCA}&ver=mapa`;
const BUSCA_LISTA = `${BUSCA}&ver=lista`;

const APARELHOS = {
  celular: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  },
  desktop: { viewport: { width: 1366, height: 768 } },
};

const falhas = [];
let passos = 0;
let sessaoAdmin;

const navegador = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
for (const [aparelho, opcoes] of Object.entries(APARELHOS)) {
  console.log(`\n${aparelho}`);
  await percorrer(aparelho, opcoes);
}
await navegador.close();

console.log(`\n${passos - falhas.length} de ${passos} verificações passaram.`);
if (falhas.length) {
  console.error(falhas.map((f) => `- ${f}`).join("\n"));
  process.exit(1);
}

async function percorrer(aparelho, opcoes) {
  const contexto = await navegador.newContext({ ...opcoes, locale: "pt-BR", acceptDownloads: true });
  const p = await contexto.newPage();
  p.setDefaultTimeout(20_000);
  const toque = Boolean(opcoes.hasTouch);
  const acionar = (alvo) => (toque ? alvo.tap() : alvo.click());

  const errosDoConsole = [];
  p.on("pageerror", (e) => errosDoConsole.push(e.message));
  p.on("console", (m) => m.type() === "error" && errosDoConsole.push(`${m.text()} ${m.location().url}`));

  const passo = async (nome, fn) => {
    passos++;
    try {
      await fn();
      console.log(`  ok  ${nome}`);
    } catch (e) {
      falhas.push(`${aparelho}: ${nome}: ${e.message.split("\n").slice(0, 12).join(" | ")}`);
      console.log(`  ERRO ${nome}: ${e.message.split("\n")[0]}`);
      if (FOTOS) await p.screenshot({ path: `${FOTOS}/ERRO-${aparelho}-${passos}.png` }).catch(() => {});
    }
  };
  const ir = (caminho) => p.goto(SITE + caminho, { waitUntil: "networkidle" });
  const saldo = async () => Number((await p.locator(".saldo").innerText()).replace(/\D/g, ""));

  const fotografar = async (nome, inteira = false) => {
    if (!FOTOS) return;
    await p.screenshot({
      path: `${FOTOS}/${aparelho}-${nome}.png`,
      fullPage: inteira,
      style: `.contatos a { color: transparent; background: #dbe2ee; border-radius: 4px }
        ${inteira ? ".menu-base, .barra-carrinho { display: none } .topo { position: static }" : ""}`,
    });
  };

  const conferirTela = async (nome, { inteira = false } = {}) => {
    await p.evaluate(() => document.fonts.ready);
    await fotografar(nome, inteira);
    const medidas = await p.evaluate(() => {
      const raiz = document.querySelector("dialog[open]") ?? document;
      const pequenos = [...raiz.querySelectorAll("a, button, input, select, textarea")]
        .filter((el) => el.checkVisibility?.() !== false && !el.closest(".so-leitor, .pular, .leaflet-control-attribution, [aria-hidden=true]"))
        // Link no meio de uma frase é exceção no critério de alvo de toque.
        .filter((el) => !(el.tagName === "A" && getComputedStyle(el).display === "inline"))
        .map((el) => (el.matches("[type=radio], [type=checkbox]") ? el.closest("label") || el : el))
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.width < 43.5 || r.height < 43.5))
        .map(({ el, r }) => `${el.className || el.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`);
      return {
        sobra: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        pequenos: [...new Set(pequenos)],
        titulos: document.querySelectorAll("h1").length,
      };
    });
    assert.equal(medidas.sobra, 0, `${nome}: a página passa ${medidas.sobra}px da largura da tela`);
    assert.deepEqual(medidas.pequenos, [], `${nome}: alvos menores que 44px`);
    assert.equal(medidas.titulos, 1, `${nome}: deve ter um h1`);
    await p.evaluate(AXE);
    const { violations } = await p.evaluate(() =>
      window.axe.run({ exclude: [[".mapa"], [".leaflet-container"], [".bolha"], [".mapa-legenda"]] }, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] }),
    );
    assert.deepEqual(
      violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`),
      [],
      `${nome}: acessibilidade`,
    );
  };

  await passo("início com exemplo e preços", async () => {
    await ir("/");
    await p.getByRole("heading", { name: /Ache quem compra/ }).waitFor();
    await p.getByText("25 créditos").first().waitFor();
    await conferirTela("01-inicio", { inteira: true });
  });

  await passo("busca em Campinas com queijos", async () => {
    await ir(BUSCA_LISTA);
    await p.locator(".resumo h2").waitFor();
    const total = Number((await p.locator(".resumo h2").innerText()).replace(/\D/g, ""));
    assert.ok(total > 100, `esperava milhares de empresas, veio ${total}`);
    await p.locator(".empresa").first().waitFor();
    await conferirTela("02-lista");
  });

  await passo("mapa Leaflet com bolhas e cor de consumo", async () => {
    await ir(BUSCA_MAPA);
    await p.locator(".mapa-area").waitFor();
    await p.locator(".bolha").first().waitFor({ timeout: 30_000 });
    await p.locator(".mapa-legenda", { hasText: /Consumo/ }).waitFor();
    await conferirTela("03-mapa");
    if (toque) {
      await acionar(p.getByRole("button", { name: "Lista", exact: true }));
      await p.locator(".resumo h2").waitFor();
    }
  });

  await passo("filtros reduzem a lista", async () => {
    await ir(BUSCA_LISTA);
    await p.locator(".resumo h2").waitFor();
    const total = Number((await p.locator(".resumo h2").innerText()).replace(/\D/g, ""));
    await acionar(p.getByRole("button", { name: /^Filtros/ }));
    await p.locator("dialog[open] select").first().selectOption("telefone");
    await acionar(p.locator("dialog[open] .dialogo-acoes .botao", { hasText: /^Ver/ }));
    await p.locator(".resumo h2").waitFor();
    const comTelefone = Number((await p.locator(".resumo h2").innerText()).replace(/\D/g, ""));
    assert.ok(comTelefone > 0 && comTelefone <= total, `${comTelefone} com telefone de ${total}`);
    await conferirTela("04-filtros");
  });

  await passo("Pix simulado recarrega créditos", async () => {
    await ir("/creditos");
    await acionar(p.getByRole("button", { name: /Escolher/ }).first());
    await p.getByRole("button", { name: /Simular pagamento/ }).waitFor();
    await conferirTela("05-pix");
    const antes = await saldo();
    await acionar(p.getByRole("button", { name: /Simular pagamento/ }));
    await p.waitForFunction((n) => Number(document.querySelector(".saldo")?.innerText.replace(/\D/g, "")) > n, antes);
    assert.ok((await saldo()) >= antes + 50);
  });

  await passo("levar para o carrinho e comprar", async () => {
    await ir(`${BUSCA}&contato=telefone`);
    await p.locator(".levar").waitFor();
    await acionar(p.getByRole("button", { name: /Adicionar .+ por .+ crédito/ }));
    await p.locator(".barra-carrinho").waitFor();
    await conferirTela("06-lista-com-carrinho");
    await acionar(p.getByRole("link", { name: "Ver carrinho" }));
    const comprarBtn = p.getByRole("button", { name: /^Comprar por/ });
    await comprarBtn.waitFor();
    await conferirTela("07-carrinho");
    const antes = await saldo();
    const custo = Number((await comprarBtn.innerText()).replace(/\D/g, ""));
    assert.ok(custo > 0 && custo <= antes, `custo ${custo} com saldo ${antes}`);
    await acionar(comprarBtn);
    await p.waitForFunction((n) => Number(document.querySelector(".saldo")?.innerText.replace(/\D/g, "")) === n, antes - custo);
  });

  await passo("download Excel e CSV com contato", async () => {
    await ir("/compras");
    await p.locator(".compras li").first().waitFor();
    await conferirTela("08-compras");
    const [xlsx] = await Promise.all([
      p.waitForEvent("download"),
      acionar(p.getByRole("button", { name: /Baixar Excel/ }).first()),
    ]);
    assert.match(xlsx.suggestedFilename(), /\.xlsx$/);
    const planilha = await readExcel(readFileSync(await xlsx.path()));
    const tabela = Array.isArray(planilha[0]) ? planilha : planilha[0].data;
    assert.ok(tabela.length > 1, "Excel sem empresas");
    assert.ok(
      tabela.slice(1).some((linha) => linha.some((v) => /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/.test(String(v)))),
      "CNPJ no Excel",
    );
    p.compradas = tabela
      .slice(1)
      .map((linha) => linha.find((v) => /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/.test(String(v))))
      .filter(Boolean)
      .map(String);

    const [csv] = await Promise.all([
      p.waitForEvent("download"),
      acionar(p.getByRole("button", { name: /Baixar CSV/ }).first()),
    ]);
    assert.match(csv.suggestedFilename(), /\.csv$/);
    const linhas = readFileSync(await csv.path(), "utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/);
    assert.ok(linhas.length > 1);
  });

  await passo("minha base compara CNPJs", async () => {
    await ir("/minha-base");
    await conferirTela("09-minha-base");
    const cnpjs = (p.compradas ?? []).slice(0, 5);
    assert.ok(cnpjs.length, "precisa de CNPJs da compra anterior");
    const csv = ["Cliente;CNPJ", ...cnpjs.map((c, i) => `C${i};${c}`), "Fora;11.222.333/0001-81"].join("\n");
    await p.locator("input[type=file]").setInputFiles({ name: "clientes.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await p.locator(".resultado-base").waitFor();
    await acionar(p.getByRole("button", { name: /^Comparar/ }));
    await p.locator(".itens li", { hasText: /São Paulo|empresas da sua lista/ }).waitFor({ timeout: 60_000 });
    await conferirTela("10-minha-base-resultado");
  });

  await passo("consultor responde", async () => {
    await ir("/consultor");
    await conferirTela("11-consultor");
    const sugestao = p.locator(".sugestoes .botao").first();
    if (await sugestao.count()) await acionar(sugestao);
    else {
      await p.locator("#pergunta").fill("Quantos restaurantes há em Campinas?");
      await p.keyboard.press("Enter");
    }
    await p.locator("div.fala-consultor").first().waitFor({ timeout: 30_000 });
    await conferirTela("12-consultor-resposta");
  });

  await passo("páginas de cidade sem JavaScript", async () => {
    await ir("/cidades");
    await conferirTela("13-cidades");
    await ir("/cidades/sp/campinas");
    assert.match(await p.title(), /Campinas/);
    assert.equal(await p.locator("script[type=module]").count(), 0);
    await conferirTela("14-cidade", { inteira: true });
  });

  await passo("redirecionamentos e 404", async () => {
    await ir("/seo/sp/sao-paulo/food-service");
    assert.match(p.url(), /\/cidades\/sp\/sao-paulo/);
    await ir("/leads");
    assert.match(p.url(), /\/buscar/);
    const r = await ir("/nao-existe");
    assert.equal(r.status(), 404);
    await conferirTela("15-nao-encontrada");
    errosDoConsole.splice(0, errosDoConsole.length, ...errosDoConsole.filter((e) => !e.includes("/nao-existe")));
  });

  await passo("opt-out pela privacidade", async () => {
    await ir("/privacidade");
    await conferirTela("16-privacidade", { inteira: true });
    if (p.compradas?.[0]) {
      await p.locator("#cnpj").fill(p.compradas[0]);
      await acionar(p.getByRole("button", { name: "Remover da base" }));
      await p.getByText(/Pedido registrado|retirada|remov/i).waitFor();
    }
  });

  await passo("admin: login e abas", async () => {
    const semSessao = await contexto.request.get(`${SITE}/api/admin/painel`);
    assert.equal(semSessao.status(), 401);
    await ir("/admin");
    await p.getByRole("button", { name: "Entrar" }).waitFor();
    await conferirTela("17-admin-entrada");
    const entrar = async (codigo) => {
      await p.locator("[name=email]").fill("infotech.business.ia@gmail.com");
      await p.locator("[name=codigo]").fill(codigo);
      await acionar(p.getByRole("button", { name: "Entrar" }));
    };
    await entrar("ERRADO");
    await p.getByText(/incorreto|inválido|errado/i).waitFor();
    await entrar(codigoAdmin);
    if (sessaoAdmin) {
      await p.getByText(/já foi usado|inválido|incorreto/i).waitFor();
      await contexto.addCookies(sessaoAdmin);
      await ir("/admin");
    }
    await p.getByRole("button", { name: "Sair" }).waitFor();
    sessaoAdmin ??= (await contexto.cookies(`${SITE}/api/admin`)).filter((c) => c.name === "gm_admin");
    errosDoConsole.splice(0, errosDoConsole.length, ...errosDoConsole.filter((e) => !e.includes("/api/admin/")));
    for (const [i, aba] of ["Negócio", "Base", "Robôs", "Saúde"].entries()) {
      await acionar(p.getByRole("button", { name: aba, exact: true }));
      await conferirTela(`${18 + i}-admin-${aba.normalize("NFD").replace(/\W/g, "").toLowerCase()}`, { inteira: true });
    }
  });

  await passo("nenhum erro inesperado no console", async () => assert.deepEqual(errosDoConsole, []));
  await contexto.close();
}
