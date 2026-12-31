/**
 * Percorre o portal como cliente e como dono, no celular e no computador, contra `wrangler dev`.
 *
 *   node scripts/preparar-local.mjs            (na raiz: banco novo e código do admin)
 *   pnpm --filter @infotech/api dev:e2e        (servidor com limite por minuto maior)
 *   pnpm --filter @infotech/web e2e
 *
 * FOTOS=pasta salva as telas. O teste compra, remove empresa e gasta o código do admin,
 * por isso só roda em endereço local.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import readExcel from "read-excel-file/node";

const SITE = process.env.SITE ?? "http://127.0.0.1:8787";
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
  p.setDefaultTimeout(8000);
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
      console.log(`  ERRO ${nome}`);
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
      // Contatos reais não saem nas fotos, e as barras fixas cairiam no meio da página inteira.
      style: `.contatos a { color: transparent; background: #dbe2ee; border-radius: 4px }
        ${inteira ? ".menu-base, .barra-carrinho { display: none } .topo { position: static }" : ""}`,
    });
  };

  /** Foto da tela e as medidas que valem para todas elas. */
  const conferirTela = async (nome, { inteira = false } = {}) => {
    await p.evaluate(() => document.fonts.ready);
    await fotografar(nome, inteira);
    const medidas = await p.evaluate(() => {
      const raiz = document.querySelector("dialog[open]") ?? document;
      const pequenos = [...raiz.querySelectorAll("a, button, input, select, textarea")]
        .filter((el) => el.checkVisibility() && !el.closest(".so-leitor, .pular"))
        // Link no meio de uma frase é exceção no critério de alvo de toque.
        .filter((el) => !(el.tagName === "A" && getComputedStyle(el).display === "inline"))
        .map((el) => (el.matches("[type=radio], [type=checkbox]") ? el.closest("label") : el))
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
      // O axe não enxerga o contorno branco que separa os nomes das cidades do mapa.
      window.axe.run({ exclude: [[".mapa-nome"]] }, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] }),
    );
    assert.deepEqual(
      violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`),
      [],
      `${nome}: acessibilidade`,
    );
  };
  const escolher = async (rotulo, procurar, opcao) => {
    await acionar(p.locator(".seletor", { hasText: rotulo }).first());
    await p.locator("dialog[open] input[type=search]").fill(procurar);
    await acionar(p.locator("dialog[open] .opcao", { hasText: opcao }).first());
    await p.locator("dialog[open]").waitFor({ state: "detached" }).catch(() => {});
  };
  const tocarNoMapa = async (cidade) => {
    const caixa = await p.locator(`path[data-nome="${cidade}"]`).first().boundingBox();
    const x = caixa.x + caixa.width / 2;
    const y = caixa.y + caixa.height / 2;
    toque ? await p.touchscreen.tap(x, y) : await p.mouse.click(x, y);
  };

  await passo("início", async () => {
    await ir("/");
    await p.getByRole("button", { name: /^Ver [\d.]+ empresas$/ }).waitFor();
    await conferirTela("01-inicio");
    await fotografar("01-inicio-inteiro", true);
  });

  if (toque) {
    await passo("deslizar o dedo sobre o mapa rola a página", async () => {
      const c = await p.locator(".mapa-area").boundingBox();
      const cdp = await contexto.newCDPSession(p);
      const dedo = (y) => [{ x: c.x + 100, y, id: 0 }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: dedo(700) });
      for (const y of [660, 600, 540, 480])
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: dedo(y) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await p.waitForFunction(() => window.scrollY > 100);
      await p.evaluate(() => window.scrollTo(0, 0));
    });
  }

  await passo("seletor de setor entende nome popular", async () => {
    await acionar(p.locator(".seletor", { hasText: "Setor" }));
    await p.locator("dialog[open] input").fill("farmacia");
    await p.locator("dialog[open] .opcao", { hasText: /farmac/i }).first().waitFor();
    await conferirTela("02-escolher-setor");
    await acionar(p.getByRole("button", { name: "Fechar" }));
    await p.locator("dialog[open]").waitFor({ state: "detached" });
  });

  await passo("toque no mapa escolhe a cidade", async () => {
    await ir("/buscar?setor=56&ver=mapa");
    await p.locator(".mapa-nome").first().waitFor();
    await conferirTela("03-mapa-estado");
    await tocarNoMapa("Campinas");
    await p.waitForURL(/cidade=6291/);
    await p.locator(".mapa-ficha", { hasText: "Campinas" }).waitFor();
    await conferirTela("04-mapa-cidade");
  });

  await passo("mapa arrasta e aproxima", async () => {
    const quadro = p.locator(".mapa-area g").first();
    const antes = await quadro.getAttribute("transform");
    const c = await p.locator(".mapa-area").boundingBox();
    const [cx, cy] = [c.x + c.width / 2, c.y + c.height / 2];
    if (toque) {
      const cdp = await contexto.newCDPSession(p);
      const dedos = (d) => [
        { x: cx - d, y: cy, id: 0 },
        { x: cx + d, y: cy, id: 1 },
      ];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: dedos(30) });
      for (const d of [45, 60, 80, 100])
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: dedos(d) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await p.mouse.move(cx, cy);
      await p.mouse.down();
      await p.mouse.move(cx + 80, cy + 40, { steps: 6 });
      await p.mouse.up();
    }
    await p.waitForTimeout(100);
    const depois = await quadro.getAttribute("transform");
    assert.notEqual(depois, antes, "o mapa não se mexeu");
    const zoom = (t) => Number(t.match(/scale\(([\d.]+)/)[1]);
    if (toque) assert.ok(zoom(depois) > zoom(antes) * 1.5, "a pinça não aproximou");
    assert.match(p.url(), /cidade=6291/, "arrastar não pode trocar a cidade");
  });

  await passo("lista da cidade com preço e filtros", async () => {
    if (toque) await acionar(p.getByRole("button", { name: "Ver lista" }));
    await p.locator(".empresa").first().waitFor();
    const total = Number((await p.locator(".resumo h2").innerText()).replace(/\D/g, ""));
    const cidades = await p.locator(".empresa .apagado").allInnerTexts();
    assert.ok(cidades.every((t) => t.includes("Campinas")), "empresa de outra cidade na lista");
    await conferirTela("05-lista");

    await acionar(p.getByRole("button", { name: /^Filtros/ }));
    await acionar(p.getByLabel("Com telefone", { exact: true }));
    await p.locator("dialog[open] .dialogo-acoes .botao", { hasText: /^Ver \d/ }).waitFor();
    await conferirTela("06-filtros");
    await acionar(p.locator("dialog[open] .dialogo-acoes .botao", { hasText: /^Ver/ }));
    const comTelefone = Number((await p.locator(".resumo h2").innerText()).replace(/\D/g, ""));
    assert.ok(comTelefone > 0 && comTelefone <= total, `${comTelefone} com telefone de ${total}`);
  });

  await passo("busca vazia explica o que fazer", async () => {
    await ir("/buscar?cidade=6291&setor=5611201&bairro=NAO+EXISTE");
    await p.getByText("Nenhuma empresa com esses filtros").waitFor();
    await acionar(p.getByRole("button", { name: "Limpar filtros" }));
    await p.locator(".empresa").first().waitFor();
  });

  await passo("carrinho com preço sempre visível", async () => {
    await ir("/buscar?setor=56&cidade=7107&contato=telefone");
    for (let i = 0; i < 3; i++) await acionar(p.getByRole("button", { name: /^Adicionar .+ ao carrinho/ }).first());
    await p.locator(".barra-carrinho", { hasText: "3 créditos" }).waitFor();
    await p.locator(".empresa").nth(1).scrollIntoViewIfNeeded();
    await conferirTela("07-lista-com-carrinho");
    await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const [barra, rodape] = await p.evaluate(() => [
      document.querySelector(".barra-carrinho").getBoundingClientRect().top,
      document.querySelector(".rodape nav").getBoundingClientRect().bottom,
    ]);
    if (toque) assert.ok(rodape <= barra, "a barra do carrinho cobre o rodapé");
    await acionar(p.getByRole("link", { name: "Ver carrinho" }));
    await p.getByRole("button", { name: "Comprar por 3 créditos" }).waitFor();
    assert.equal(await saldo(), 25, "conta nova começa com 25 créditos");
    await conferirTela("08-carrinho");
  });

  await passo("compra entrega Excel e CSV com contato", async () => {
    const botao = p.getByRole("button", { name: "Comprar por 3 créditos" });
    toque ? await botao.tap() : await botao.dblclick().catch(() => {});
    await p.getByText("Seu arquivo está pronto").waitFor();
    assert.equal(await saldo(), 22, "3 créditos debitados uma vez só");
    await conferirTela("09-compra-pronta");

    const baixar = async (nome) => {
      const [arquivo] = await Promise.all([
        p.waitForEvent("download"),
        acionar(p.getByRole("link", { name: nome }).first()),
      ]);
      return { nome: arquivo.suggestedFilename(), conteudo: readFileSync(await arquivo.path()) };
    };
    const csv = await baixar("Baixar CSV");
    assert.match(csv.nome, /\.csv$/);
    const linhas = csv.conteudo.toString("utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/);
    assert.equal(linhas.length, 4, "cabeçalho e 3 empresas no CSV");
    assert.match(linhas[1], /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/, "CNPJ completo no CSV");

    const xlsx = await baixar("Baixar Excel");
    assert.match(xlsx.nome, /\.xlsx$/);
    const planilha = await readExcel(xlsx.conteudo);
    const tabela = Array.isArray(planilha[0]) ? planilha : planilha[0].data;
    assert.equal(tabela.length, 4, "cabeçalho e 3 empresas no Excel");
    assert.ok(tabela[1].some((v) => /\(\d{2}\)/.test(String(v))), "telefone no Excel");
    p.compradas = linhas.slice(1).map((l) => l.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/)[0]);
  });

  await passo("sem saldo, o Pix simulado completa a compra", async () => {
    await ir("/buscar?setor=56&cidade=7107");
    await acionar(p.getByRole("button", { name: /^Adicionar (todas|as)/ }));
    await p.locator(".barra-carrinho").waitFor();
    await ir("/carrinho");
    await acionar(p.locator(".resumo-compra .botao", { hasText: /^Adicionar/ }));
    await p.getByRole("button", { name: "Simular pagamento do Pix" }).waitFor();
    await conferirTela("10-pix-simulado");
    const antes = await saldo();
    await acionar(p.getByRole("button", { name: "Simular pagamento do Pix" }));
    const comprar = p.getByRole("button", { name: /^Comprar por/ });
    await comprar.waitFor();
    const comPix = await saldo();
    assert.ok(comPix >= antes + 50, "créditos do Pix no saldo");
    await conferirTela("11-carrinho-com-saldo");
    const custo = Number((await comprar.innerText()).replace(/\D/g, ""));
    await acionar(comprar);
    await p.getByText("Seu arquivo está pronto").waitFor();
    assert.equal(await saldo(), comPix - custo);
  });

  await passo("histórico de compras e extrato", async () => {
    await ir("/compras");
    await p.locator(".compras li").nth(1).waitFor();
    await conferirTela("12-compras");
    await ir("/creditos");
    await p.locator(".extrato li").nth(3).waitFor();
    await conferirTela("13-creditos", { inteira: true });
  });

  await passo("outra pessoa não abre a compra", async () => {
    await ir("/compras");
    const arquivo = await p.locator(".baixar a").first().getAttribute("href");
    const outro = await navegador.newContext();
    const r = await outro.request.get(SITE + arquivo);
    assert.equal(r.status(), 404);
    await outro.close();
  });

  await passo("minha base: planilha marca quem já é cliente", async () => {
    await ir("/minha-base");
    await conferirTela("14-minha-base");
    const csv = ["Cliente;CNPJ;Cidade", ...(p.compradas ?? []).map((c, i) => `Cliente ${i};${c};X`), "Fora;11.222.333/0001-81;Y"].join("\n");
    await p.locator("input[type=file]").setInputFiles({ name: "clientes.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await p.locator(".resultado-base").waitFor();
    assert.deepEqual(await p.locator(".resultado-base .numeros dd").allInnerTexts(), ["4", "3"]);
    await conferirTela("15-minha-base-resultado");
  });

  await passo("minha base: Excel baixado também é aceito", async () => {
    const id = (await (await contexto.request.get(`${SITE}/v1/compras`)).json()).compras.at(-1).id;
    const xlsx = await (await contexto.request.get(`${SITE}/v1/compras/${id}/arquivo?formato=xlsx`)).body();
    await p.locator("input[type=file]").setInputFiles({
      name: "clientes.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: xlsx,
    });
    await p.locator(".resultado-base", { hasText: "clientes.xlsx" }).waitFor();
    assert.deepEqual(await p.locator(".resultado-base .numeros dd").allInnerTexts(), ["3", "3"]);
    await p.locator("input[type=file]").setInputFiles({ name: "vazia.csv", mimeType: "text/csv", buffer: Buffer.from("nome\nana") });
    await p.getByText("Não encontramos nenhum CNPJ válido").waitFor();
  });

  await passo("consultor responde com número da base", async () => {
    await ir("/consultor");
    await conferirTela("16-consultor");
    await acionar(p.getByRole("button", { name: "Quantos restaurantes há em Campinas?" }));
    const resposta = p.locator("div.fala-consultor").first();
    await resposta.waitFor();
    const pagina = await (await contexto.request.get(`${SITE}/cidades/campinas`)).text();
    const [, real] = pagina.match(/Restaurantes e similares<\/span><strong>(\d+)/);
    assert.match(await resposta.innerText(), new RegExp(`\\b${real} empresas`), "número diferente da página da cidade");
    await p.locator("#pergunta").fill("quais cidades têm mais padarias?");
    await p.keyboard.press("Enter");
    await p.locator("div.fala-consultor").nth(1).waitFor();
    await p.waitForTimeout(600);
    await conferirTela("17-consultor-resposta");
    await acionar(resposta.locator("a").first());
    await p.waitForURL(/\/buscar/);
  });

  await passo("página de cidade funciona sem JavaScript", async () => {
    await ir("/cidades");
    await conferirTela("18-cidades");
    await ir("/cidades/campinas");
    assert.match(await p.title(), /Campinas/);
    assert.equal(await p.locator("script[type=module]").count(), 0);
    await conferirTela("19-cidade");
    await fotografar("19-cidade-inteira", true);
    await acionar(p.locator(".ranking a").first());
    await p.locator(".empresa").first().waitFor();
  });

  await passo("endereços antigos e página inexistente", async () => {
    await ir("/seo/sp/sao-paulo/food-service");
    assert.match(p.url(), /\/cidades\/sao-paulo$/);
    await ir("/leads");
    assert.match(p.url(), /\/buscar/);
    const r = await ir("/nao-existe");
    assert.equal(r.status(), 404);
    await conferirTela("20-nao-encontrada");
    // O próprio navegador registra o 404 da página no console.
    errosDoConsole.splice(0, errosDoConsole.length, ...errosDoConsole.filter((e) => !e.includes("/nao-existe")));
  });

  await passo("empresa pede remoção e some da base", async () => {
    await ir("/privacidade");
    await conferirTela("21-privacidade", { inteira: true });
    const aVenda = async () =>
      (await (await contexto.request.get(`${SITE}/api/busca?cidade=7107&setor=56`)).json()).total;
    const antes = await aVenda();
    await p.locator("#cnpj").fill(p.compradas[0]);
    await acionar(p.getByRole("button", { name: "Remover da base" }));
    await p.getByText("Pedido registrado").waitFor();
    assert.equal(await aVenda(), antes - 1);
  });

  await passo("admin: só entra com código, uma vez", async () => {
    const semSessao = await contexto.request.get(`${SITE}/api/admin/painel`);
    assert.equal(semSessao.status(), 401);
    await ir("/admin");
    await p.getByRole("button", { name: "Entrar" }).waitFor();
    await conferirTela("22-admin-entrada");
    const entrar = async (codigo) => {
      await p.locator("[name=email]").fill("infotech.business.ia@gmail.com");
      await p.locator("[name=codigo]").fill(codigo);
      await acionar(p.getByRole("button", { name: "Entrar" }));
    };
    await entrar("ERRADO");
    await p.getByText("E-mail ou código incorreto").waitFor();
    await entrar(codigoAdmin);
    if (sessaoAdmin) {
      await p.getByText("já foi usado").waitFor();
      await contexto.addCookies(sessaoAdmin);
      await ir("/admin");
    }
    await p.getByRole("button", { name: "Sair" }).waitFor();
    sessaoAdmin ??= (await contexto.cookies(`${SITE}/api/admin`)).filter((c) => c.name === "gm_admin");
    // As recusas acima são o esperado: 401 sem sessão e com código errado.
    errosDoConsole.splice(0, errosDoConsole.length, ...errosDoConsole.filter((e) => !e.includes("/api/admin/")));
  });

  await passo("admin: seções legíveis e CSV", async () => {
    for (const [i, aba] of ["Negócio", "Base", "Cobertura", "Saúde"].entries()) {
      await acionar(p.getByRole("button", { name: aba, exact: true }));
      await conferirTela(`${23 + i}-admin-${aba.normalize("NFD").replace(/\W/g, "").toLowerCase()}`, { inteira: true });
    }
    await acionar(p.getByRole("button", { name: "Base", exact: true }));
    const [arquivo] = await Promise.all([
      p.waitForEvent("download"),
      acionar(p.getByRole("link", { name: "Baixar CSV: Por setor" })),
    ]);
    assert.ok(readFileSync(await arquivo.path(), "utf8").trim().split("\n").length > 10);
    await p.locator(".admin-filtros select").nth(2).selectOption("56");
    await p.locator(".numeros dd", { hasText: /^450$/ }).waitFor();
  });

  await passo("nenhum erro no console", async () => assert.deepEqual(errosDoConsole, []));
  await contexto.close();
}
