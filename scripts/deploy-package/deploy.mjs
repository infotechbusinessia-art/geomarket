import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PREFIXO = "geomarket-";
const PROTEGIDOS = /investx|einstein/i;
const WORKER = "geomarket-api";
const BANCO = "geomarket-db";
const CONFIG = "wrangler.toml";
const CONFIG_REAL = "wrangler.runtime.toml";
const API = process.env.CLOUDFLARE_API_BASE_URL ?? "https://api.cloudflare.com/client/v4";
const SEM_ID = "00000000-0000-0000-0000-000000000000";

const SECOES_PERMITIDAS = new Set(["", "assets", "d1_databases", "ai", "vars"]);
const CHAVES_PERMITIDAS = new Set(["name", "main", "no_bundle", "compatibility_date", "workers_dev"]);

class Falha extends Error {}

/**
 * Só passa o que este pacote usa: um Worker em workers.dev, um D1 e a IA.
 * Rota, domínio, cron, KV, R2 ou qualquer bloco novo falha aqui, antes de falar com a conta.
 */
export function conferirConfig(texto) {
  const recursos = [];
  let secao = "";
  for (const bruta of texto.split("\n")) {
    const linha = bruta.trim();
    if (!linha || linha.startsWith("#")) continue;
    const cabecalho = linha.match(/^\[+\s*([\w.]+)\s*\]+$/);
    if (cabecalho) {
      secao = cabecalho[1];
      if (!SECOES_PERMITIDAS.has(secao)) throw new Falha(`${CONFIG}: a seção [${secao}] não é permitida.`);
      continue;
    }
    const [, chave, valor] = linha.match(/^([\w.]+)\s*=\s*(.+)$/) ?? [];
    if (!chave) throw new Falha(`${CONFIG}: linha não reconhecida: ${linha}`);
    if (secao === "" && !CHAVES_PERMITIDAS.has(chave)) {
      throw new Falha(`${CONFIG}: a opção ${chave} não é permitida.`);
    }
    if (chave === "workers_dev" && valor !== "true") throw new Falha("O deploy é só em workers.dev.");
    if (chave === "name" && secao === "") recursos.push({ tipo: "Worker", nome: valor.replaceAll('"', "") });
    if (chave === "database_name") recursos.push({ tipo: "D1", nome: valor.replaceAll('"', "") });
  }
  for (const { tipo, nome } of recursos) {
    if (!nome.startsWith(PREFIXO) || PROTEGIDOS.test(nome)) {
      throw new Falha(`${tipo} "${nome}" está fora do prefixo ${PREFIXO}. Nada foi alterado.`);
    }
  }
  const nomes = recursos.map((r) => r.nome).join();
  if (nomes !== `${WORKER},${BANCO}`) throw new Falha(`Recursos inesperados: ${nomes || "nenhum"}.`);
  return recursos;
}

/** 20 caracteres sem 0/O e 1/I: cerca de 100 bits, inviável de adivinhar. */
export function gerarCodigo() {
  const letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(20), (b) => letras[b % letras.length])
    .join("")
    .replace(/(.{5})(?!$)/g, "$1-");
}

async function cloudflare(metodo, caminho, corpo) {
  const r = await fetch(API + caminho, {
    method: metodo,
    headers: {
      authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
      "content-type": "application/json",
    },
    body: corpo && JSON.stringify(corpo),
  });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok || !dados.success) {
    const motivo = (dados.errors ?? []).map((e) => `${e.code} ${e.message}`).join("; ");
    throw new Falha(`A Cloudflare recusou ${metodo} ${caminho} (HTTP ${r.status}). ${motivo}`);
  }
  return dados.result;
}

async function escolherConta() {
  if (!process.env.CLOUDFLARE_API_TOKEN) {
    throw new Falha("Passe o token no próprio comando: CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan");
  }
  const contas = await cloudflare("GET", "/accounts");
  const alvo =
    contas.find((c) => c.id === process.env.CLOUDFLARE_ACCOUNT_ID) ??
    contas.find((c) => /infotech\.business/i.test(c.name)) ??
    (contas.length === 1 ? contas[0] : null);
  if (!alvo) throw new Falha("O token vê mais de uma conta. Informe também CLOUDFLARE_ACCOUNT_ID.");
  return alvo;
}

async function situacao(conta) {
  const workers = await cloudflare("GET", `/accounts/${conta.id}/workers/scripts`);
  const bancos = await cloudflare("GET", `/accounts/${conta.id}/d1/database?name=${BANCO}`);
  return {
    worker: workers.some((w) => w.id === WORKER),
    outros: workers.filter((w) => !String(w.id).startsWith(PREFIXO)).length,
    banco: bancos.find((b) => b.name === BANCO)?.uuid ?? null,
  };
}

/** O token chega ao wrangler só pelo ambiente deste processo; segredos vão pela entrada padrão. */
function wrangler(args, { conta, entrada, silencioso = false } = {}) {
  const r = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], {
    input: entrada,
    stdio: [entrada === undefined ? "ignore" : "pipe", silencioso ? "pipe" : "inherit", "inherit"],
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
      ...(conta && { CLOUDFLARE_ACCOUNT_ID: conta.id }),
    },
  });
  if (r.status !== 0) throw new Falha(`O comando "wrangler ${args.slice(0, 3).join(" ")}" falhou.`);
  return r.stdout ?? "";
}

function garantirWrangler() {
  if (existsSync("node_modules/wrangler/bin/wrangler.js")) return;
  if (spawnSync("npm", ["ci"], { stdio: "inherit" }).status !== 0) throw new Falha("npm ci falhou.");
}

/** Schema sempre (não apaga nada); a carga só quando o arquivo é diferente da que está no banco. */
function prepararBanco(onde, opcoes) {
  const d1 = (...args) => ["d1", "execute", BANCO, onde, "--yes", ...args, ...opcoes.config];
  console.log("\nSchema do banco");
  wrangler(d1("--file", "sql/schema.sql"), { ...opcoes, silencioso: true });

  const nova = readFileSync("sql/carga.impressao", "utf8").trim();
  const atual = wrangler(d1("--json", "--command", "SELECT impressao FROM carga_aplicada"), {
    ...opcoes,
    silencioso: true,
  });
  if (atual.includes(`"${nova}"`)) {
    console.log(`Carga ${nova} já está no banco.`);
  } else {
    console.log(`Aplicando a carga ${nova}`);
    wrangler(d1("--file", "sql/carga.sql"), { ...opcoes, silencioso: true });
  }
}

/** Código novo encerra as sessões abertas: quem entrou com o anterior precisa do novo. */
function trocarCodigo(conta, config) {
  const codigo = gerarCodigo();
  wrangler(["secret", "put", "ADMIN_BOOTSTRAP_CODE", ...config], { conta, entrada: codigo });
  wrangler(
    ["d1", "execute", BANCO, "--remote", "--yes", "--command", "DELETE FROM admin_sessao", ...config],
    { conta, silencioso: true },
  );
  return codigo;
}

function mostrarCodigo(codigo) {
  console.log(`
Acesso ao /admin (aparece só agora e vale um login):
  e-mail: infotech.business.ia@gmail.com
  código: ${codigo}
Para gerar outro: CLOUDFLARE_API_TOKEN='…' ./deploy.sh novo-codigo`);
}

async function plan() {
  const recursos = conferirConfig(readFileSync(CONFIG, "utf8"));
  const conta = await escolherConta();
  const s = await situacao(conta);
  console.log(`PLANO (nada é alterado)
Conta: ${conta.name}

Será alterado:
  Worker ${WORKER}: ${s.worker ? "existe, recebe a nova versão" : "será criado"} (só em workers.dev)
  D1 ${BANCO}: ${s.banco ? "existe, recebe tabelas novas e a carga se ela mudou" : "será criado"}
  Segredos do Worker: MOCK_WEBHOOK_SECRET e ADMIN_BOOTSTRAP_CODE

Não será alterado:
  ${s.outros} Worker(s) sem o prefixo ${PREFIXO}
  Pages, DNS, zonas, Access, cobrança, KV e R2: este pacote não chama essas APIs

OK: ${recursos.length} recursos, todos com o prefixo ${PREFIXO}.
Próximo passo: CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply`);
}

async function apply() {
  const base = readFileSync(CONFIG, "utf8");
  conferirConfig(base);
  garantirWrangler();
  const conta = await escolherConta();
  let { banco } = await situacao(conta);
  console.log(`Conta: ${conta.name}`);
  if (!banco) {
    banco = (await cloudflare("POST", `/accounts/${conta.id}/d1/database`, { name: BANCO })).uuid;
    console.log(`D1 ${BANCO} criado.`);
  }

  // Só identificadores: nenhum segredo entra neste arquivo.
  writeFileSync(
    CONFIG_REAL,
    base.replace(SEM_ID, banco).replace("[vars]", `[vars]\nCF_ACCOUNT_ID = "${conta.id}"`),
  );
  const config = ["--config", CONFIG_REAL];
  prepararBanco("--remote", { conta, config });

  console.log("\nSegredos do Worker");
  wrangler(["secret", "put", "MOCK_WEBHOOK_SECRET", ...config], {
    conta,
    entrada: randomBytes(32).toString("hex"),
  });
  const codigo = trocarCodigo(conta, config);

  console.log("\nPublicando");
  try {
    wrangler(["deploy", ...config], { conta });
  } catch (e) {
    console.error("O código do /admin não foi mostrado. Rode o apply de novo para gerar outro.");
    throw e;
  }
  const { subdomain } = await cloudflare("GET", `/accounts/${conta.id}/workers/subdomain`);
  const url = `https://${WORKER}.${subdomain}.workers.dev`;
  console.log(`\nPublicado em ${url}`);
  mostrarCodigo(codigo);
  console.log(`\nConfira com: ./deploy.sh smoke ${url}`);
}

async function novoCodigo() {
  if (!existsSync(CONFIG_REAL)) throw new Falha("Rode o apply primeiro, nesta mesma pasta.");
  garantirWrangler();
  mostrarCodigo(trocarCodigo(await escolherConta(), ["--config", CONFIG_REAL]));
}

function local() {
  garantirWrangler();
  const config = ["--config", CONFIG];
  prepararBanco("--local", { config });
  const codigo = gerarCodigo();
  writeFileSync(
    ".dev.vars",
    [
      `MOCK_WEBHOOK_SECRET=${randomBytes(32).toString("hex")}`,
      `ADMIN_BOOTSTRAP_CODE=${codigo}`,
      // Conta "acima do teto": sem isso o wrangler abriria o login da Cloudflare ao chamar a IA.
      "MOCK_ACCOUNT_AI_NEURONS=10000",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log(`\nCódigo do /admin local: ${codigo}\nEm outro terminal: ./deploy.sh smoke http://127.0.0.1:8788\n`);
  wrangler(["dev", "--local", "--ip", "127.0.0.1", "--port", "8788", ...config]);
}

/** Percorre o site como um visitante novo. Cria uma conta de teste, um Pix simulado e uma compra. */
async function smoke(endereco) {
  if (!endereco) throw new Falha("Uso: ./deploy.sh smoke https://geomarket-api.<subdominio>.workers.dev");
  const base = new URL(endereco).origin;
  const cookies = new Map();
  const pedir = (caminho, corpo, { anonimo = false } = {}) =>
    fetch(base + caminho, {
      method: corpo ? "POST" : "GET",
      redirect: "manual",
      headers: {
        ...(corpo && { "content-type": "application/json" }),
        ...(!anonimo && cookies.size && { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") }),
      },
      body: corpo && JSON.stringify(corpo),
    }).then((r) => {
      for (const c of anonimo ? [] : r.headers.getSetCookie()) {
        const [, nome, valor] = c.match(/^([^=]+)=([^;]*)/);
        cookies.set(nome, valor);
      }
      return r;
    });
  const json = async (caminho, corpo) => {
    const r = await pedir(caminho, corpo);
    const texto = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status} ${texto.slice(0, 200)}`);
    return JSON.parse(texto);
  };
  const exigir = (condicao, motivo) => {
    if (!condicao) throw new Error(motivo);
  };

  let falhas = 0;
  const testar = async (nome, fn) => {
    try {
      console.log(`OK     ${nome}: ${await fn()}`);
    } catch (e) {
      falhas++;
      console.log(`FALHOU ${nome}: ${e.message}`);
    }
  };

  let empresa;
  let compra;
  let cnpj;
  await testar("início", async () => {
    const r = await pedir("/");
    exigir(r.status === 200 && (await r.text()).includes("Info Tech BI Geo Market"), `HTTP ${r.status}`);
    return "página nova no ar";
  });
  await testar("página de cidade", async () => {
    const r = await pedir("/cidades/sao-paulo");
    exigir((await r.text()).includes("<h1>Empresas em São Paulo (SP)</h1>"), `HTTP ${r.status}`);
    const antiga = await pedir("/seo/sp/sao-paulo/food-service");
    exigir(antiga.status === 301, `endereço antigo devolveu ${antiga.status}`);
    return "São Paulo, com o endereço antigo redirecionando";
  });
  await testar("mapa", async () => {
    const { municipios } = await json("/dados/mapa-sp.json");
    exigir(municipios.length > 600, `${municipios.length} municípios`);
    return `${municipios.length} municípios`;
  });
  await testar("busca", async () => {
    const r = await json("/api/busca?setor=56&cidade=7107&contato=telefone");
    exigir(r.total > 0, "nenhum resultado");
    exigir(typeof r.empresas[0].telefone === "boolean", "a busca mostrou contato antes da compra");
    empresa = r.empresas[0];
    return `${r.total} empresas de alimentação com telefone em São Paulo`;
  });
  await testar("Pix simulado", async () => {
    const antes = (await json("/v1/carteira")).saldo;
    const { pagamentoId } = await json("/v1/pagamentos/pix", {
      pacoteId: "inicial",
      idem: `smoke-${randomBytes(8).toString("hex")}`,
    });
    const { saldo } = await json(`/v1/pagamentos/${pagamentoId}/simular-aprovacao`, {});
    exigir(saldo === antes + 500, `saldo foi de ${antes} para ${saldo}`);
    return `saldo de ${antes} para ${saldo} créditos`;
  });
  await testar("compra", async () => {
    const r = await json("/v1/compras", {
      itens: [{ lead_id: empresa.id, nivel: "essencial" }],
      idem: `smoke-${randomBytes(8).toString("hex")}`,
    });
    compra = r.compra.id;
    exigir(r.compra.creditos === 1, `cobrou ${r.compra.creditos}`);
    return `1 empresa por 1 crédito, saldo ${r.saldo}`;
  });
  await testar("arquivos", async () => {
    const csv = await (await pedir(`/v1/compras/${compra}/arquivo?formato=csv`)).text();
    cnpj = csv.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/)?.[0];
    exigir(csv.trim().split("\n").length === 2 && cnpj, "CSV sem a empresa comprada");
    const xlsx = Buffer.from(await (await pedir(`/v1/compras/${compra}/arquivo?formato=xlsx`)).arrayBuffer());
    exigir(xlsx.subarray(0, 2).toString() === "PK", "Excel inválido");
    return `CSV com 1 empresa e Excel de ${xlsx.length} bytes`;
  });
  await testar("compra é privada", async () => {
    const r = await pedir(`/v1/compras/${compra}/arquivo?formato=csv`, null, { anonimo: true });
    exigir(r.status === 404, `outro visitante recebeu HTTP ${r.status}`);
    return "outro visitante recebe 404";
  });
  await testar("minha base", async () => {
    const r = await json("/v1/dedupe", { cnpjs: [cnpj] });
    exigir(r.encontradas.length === 1, "não reconheceu a empresa comprada");
    return "reconheceu a empresa comprada";
  });
  await testar("consultor", async () => {
    const r = await json("/v1/ia/mensagens", { mensagem: "Quantos restaurantes há em Campinas?" });
    exigir(/Campinas/.test(r.resposta) && /\d/.test(r.resposta), r.resposta);
    return r.modo === "ia" ? "respondeu com IA" : `respondeu direto da base, sem IA (${r.motivo})`;
  });
  await testar("admin fechado", async () => {
    exigir((await pedir("/admin")).status === 200, "página fora do ar");
    const painel = await pedir("/api/admin/painel");
    exigir(painel.status === 401, `painel sem login devolveu ${painel.status}`);
    const errado = await pedir("/api/admin/entrar", { email: "infotech.business.ia@gmail.com", codigo: "ERRADO" });
    exigir(errado.status === 401, `código errado devolveu ${errado.status}`);
    const antigas = await pedir("/data/metrics-current.json");
    exigir(antigas.status === 404, "as métricas do painel continuam públicas");
    return "sem login não há painel nem métricas";
  });

  if (falhas) throw new Falha(`SMOKE FALHOU: ${falhas} verificação(ões).`);
  console.log("SMOKE OK");
}

const COMANDOS = { plan, apply, smoke, local, "novo-codigo": novoCodigo };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.chdir(dirname(fileURLToPath(import.meta.url)));
  const [, , comando, ...args] = process.argv;
  if (!Object.hasOwn(COMANDOS, comando ?? "")) {
    console.log("Uso: CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan | apply | novo-codigo\n     ./deploy.sh smoke <url> | local");
    process.exit(2);
  }
  try {
    await COMANDOS[comando](...args);
  } catch (e) {
    console.error(`ERRO: ${e instanceof Falha ? e.message : e.stack}`);
    process.exit(1);
  }
}
