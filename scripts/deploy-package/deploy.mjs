import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PREFIXO = "geomarket-";
const PROTEGIDOS = /investx|einstein/i;
const STAGING = process.env.GEOMARKET_STAGING === "1";
const WORKER = STAGING ? "geomarket-api-staging" : "geomarket-api";
const BANCO = STAGING ? "geomarket-db-staging" : "geomarket-db";
const KV = STAGING ? "geomarket-kv-staging" : "geomarket-kv";
const CONFIG = STAGING && existsSync("wrangler.staging.toml") ? "wrangler.staging.toml" : "wrangler.toml";
const CONFIG_REAL = "wrangler.runtime.toml";
const API = process.env.CLOUDFLARE_API_BASE_URL ?? "https://api.cloudflare.com/client/v4";

const SECOES_PERMITIDAS = new Set(["", "assets", "d1_databases", "kv_namespaces", "ai", "vars"]);
const CHAVES_PERMITIDAS = new Set(["name", "main", "no_bundle", "compatibility_date", "workers_dev"]);

class Falha extends Error {}

/** O KV entra sem id real: o `apply` procura o namespace pelo nome. Id escrito à mão poderia ser de outro projeto. */
const KV_SEM_ID = /^"0{8}-0{4}-0{4}-0{4}-0{11}[01]"$/;

/**
 * Só passa o que este pacote usa: um Worker em workers.dev, um D1, um KV e a IA.
 * Rota, domínio, cron, R2, outro KV ou qualquer bloco novo falha aqui, antes de falar com a conta.
 */
export function conferirConfig(texto) {
  const recursos = [];
  let secao = "";
  let kvs = 0;
  for (const bruta of texto.split("\n")) {
    const linha = bruta.trim();
    if (!linha || linha.startsWith("#")) continue;
    const cabecalho = linha.match(/^\[+\s*([\w.]+)\s*\]+$/);
    if (cabecalho) {
      secao = cabecalho[1];
      if (!SECOES_PERMITIDAS.has(secao)) throw new Falha(`${CONFIG}: a seção [${secao}] não é permitida.`);
      if (secao === "kv_namespaces" && ++kvs > 1) throw new Falha(`${CONFIG}: só um KV é permitido.`);
      continue;
    }
    const [, chave, valor] = linha.match(/^([\w.]+)\s*=\s*(.+)$/) ?? [];
    if (!chave) throw new Falha(`${CONFIG}: linha não reconhecida: ${linha}`);
    if (secao === "" && !CHAVES_PERMITIDAS.has(chave)) {
      throw new Falha(`${CONFIG}: a opção ${chave} não é permitida.`);
    }
    if (secao === "kv_namespaces" && !(chave === "binding" ? valor === '"KV"' : /^(preview_)?id$/.test(chave) && KV_SEM_ID.test(valor))) {
      throw new Falha(`${CONFIG}: o KV só aceita o binding KV e o id em branco.`);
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
    stdio: [entrada === undefined ? "ignore" : "pipe", silencioso ? "pipe" : "inherit", silencioso ? "pipe" : "inherit"],
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
      ...(conta && { CLOUDFLARE_ACCOUNT_ID: conta.id }),
    },
  });
  if (r.status !== 0) {
    if (silencioso) console.error((r.stderr || r.stdout || "").slice(-2000));
    throw new Falha(`O comando "wrangler ${args.slice(0, 3).join(" ")}" falhou.`);
  }
  return r.stdout ?? "";
}

function garantirWrangler() {
  if (existsSync("node_modules/wrangler/bin/wrangler.js")) return;
  if (spawnSync("npm", ["ci"], { stdio: "inherit" }).status !== 0) throw new Falha("npm ci falhou.");
}

/** Wrangler 3 não aceita run_worker_first em array e falha no meio do apply. */
function exigirWrangler4() {
  const out = wrangler(["--version"], { silencioso: true });
  const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m || Number(m[1]) < 4) {
    throw new Falha(`Este pacote exige wrangler 4.x (achou: ${out.trim() || "desconhecido"}). Rode npm ci de novo.`);
  }
}

/** Confere o wrangler.toml com --dry-run antes de qualquer mudança no D1. */
function validarConfigAntesDoD1(conta, config) {
  console.log("\nValidando configuração (wrangler deploy --dry-run)…");
  wrangler(["deploy", "--dry-run", ...config], { conta });
  console.log("Configuração OK (wrangler 4 aceita assets/run_worker_first).");
}

/** Colunas que o código exige em cada versão. CREATE IF NOT EXISTS não corrige tabela velha. */
const COLUNAS_CRITICAS = {
  4: {
    pedido: ["id", "conta_id", "seq", "versao", "itens_json", "etiquetas", "niveis", "qtd", "creditos"],
    sessao: ["token_hash", "conta_id", "expira_em"],
    acesso: ["conta_id", "codigo_hash"],
    conta: ["id", "criada_em"],
    optout: ["cnpj", "pedido_em", "canal"],
    admin_auditoria: ["em", "por", "acao", "de", "para"],
    schema_meta: ["versao", "aplicada_em"],
  },
  5: {
    enriquecimento: ["cnpj", "versao", "linha", "uf", "nome_busca", "subtipo", "subtipo_conf", "frentes_ok", "atualizado_em"],
    enriquecimento_frente: ["cnpj", "frente", "estado", "fonte", "dados_json", "em"],
    subtipo_correcao: ["cnpj", "subtipo", "por", "em"],
    enriquecimento_pedido: ["cnpj", "por", "em", "atendido_em"],
    robo_execucao: ["id", "uf", "inicio", "estado", "resumo_json"],
    acompanhamento: ["conta_id", "etiqueta", "estado", "em"],
  },
  6: {
    geo_enriquecimento: ["cnpj", "uf", "lat", "lon", "nivel", "precisao", "fonte", "atualizado_em"],
  },
};
const PRIMEIRA_VERSAO = 4;

/** Lê a versão esperada do pacote (sql/schema.versao). */
export function versaoDoSchema() {
  return readFileSync("sql/schema.versao", "utf8").trim();
}

const numeroDaVersao = (texto) => Number(/^geomarket-schema-(\d+)$/.exec(texto ?? "")?.[1] ?? NaN);

/** "0005_enriquecimento.sql" → { numero: 5, arquivo }. */
export function listarMigracoes(nomes) {
  return nomes
    .map((arquivo) => ({ numero: Number(/^(\d{4})_[\w-]+\.sql$/.exec(arquivo)?.[1] ?? NaN), arquivo }))
    .filter((m) => Number.isInteger(m.numero))
    .sort((a, b) => a.numero - b.numero);
}

/** Migração só acrescenta. Qualquer comando que apague ou altere o que existe reprova o arquivo. */
export function conferirMigracao(sql, nome = "migração") {
  const comandos = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const ruim = comandos.find((c) => !/^CREATE (TABLE|(UNIQUE )?INDEX) IF NOT EXISTS /i.test(c));
  if (ruim) throw new Falha(`${nome}: só CREATE … IF NOT EXISTS é permitido. Recusado: ${ruim.slice(0, 80)}`);
}

/** Resultados de um `wrangler d1 execute --json`, um por comando. Resposta ilegível é erro, nunca "banco vazio". */
export function resultadosDoJson(saida) {
  let bruto;
  try {
    bruto = JSON.parse(saida.slice(Math.max(0, saida.search(/[[{]/))));
  } catch {
    throw new Falha("Não consegui ler a resposta do D1. Nada foi alterado.");
  }
  const blocos = Array.isArray(bruto) ? bruto : [bruto];
  if (!blocos.length || !blocos.every((b) => Array.isArray(b?.results))) {
    throw new Falha("O D1 respondeu em um formato inesperado. Nada foi alterado.");
  }
  return blocos.map((b) => b.results);
}

/** O que falta para o banco servir na versão dada. */
export function colunasQueFaltam(versao, colunasPorTabela) {
  const faltam = [];
  for (const [v, tabelas] of Object.entries(COLUNAS_CRITICAS)) {
    if (Number(v) > versao) continue;
    for (const [tabela, precisas] of Object.entries(tabelas)) {
      const tem = new Set(colunasPorTabela[tabela] ?? []);
      faltam.push(...precisas.filter((c) => !tem.has(c)).map((c) => `${tabela}.${c}`));
    }
  }
  return faltam;
}

/**
 * Decide o que fazer com o banco. Só há quatro saídas e nenhuma apaga dados:
 * criar (vazio), migrar (versão conhecida e mais velha), nada (já está certo) ou parar e explicar.
 */
export function planoDoSchema({ colunasPorTabela, versaoGravada, esperada, migracoes }) {
  const alvo = numeroDaVersao(esperada);
  if (!Number.isInteger(alvo)) return { acao: "parar", motivo: `versão inválida no pacote: ${esperada || "vazia"}` };
  if (!Object.keys(colunasPorTabela).length) return { acao: "criar" };

  const atual = numeroDaVersao(versaoGravada);
  if (!Number.isInteger(atual) || atual < PRIMEIRA_VERSAO) {
    return { acao: "parar", motivo: `o banco tem tabelas, mas a versão gravada é "${versaoGravada || "nenhuma"}"` };
  }
  if (atual > alvo) return { acao: "parar", motivo: `o banco está na versão ${atual}, mais nova que a ${alvo} deste pacote` };
  const faltam = colunasQueFaltam(atual, colunasPorTabela);
  if (faltam.length) return { acao: "parar", motivo: `o banco diz ser a versão ${atual}, mas falta ${faltam.join(", ")}` };
  if (atual === alvo) return { acao: "nada" };

  const passos = migracoes.filter((m) => m.numero > atual && m.numero <= alvo);
  if (passos.length !== alvo - atual) return { acao: "parar", motivo: `falta migração entre as versões ${atual} e ${alvo}` };
  return { acao: "migrar", passos };
}

/** Leva o banco até a versão do pacote sem apagar nada. Repetir não tem efeito. */
export function prepararBanco(onde, opcoes, executar = wrangler) {
  const d1 = (...args) => ["d1", "execute", BANCO, onde, "--yes", ...args, ...opcoes.config];
  const consultar = (sql) => resultadosDoJson(executar(d1("--json", "--command", sql), { ...opcoes, silencioso: true }));
  const rodarArquivo = (arquivo) => executar(d1("--file", arquivo), { ...opcoes, silencioso: true });

  if (process.env.RESET_D1 === "1") {
    if (onde !== "--local") {
      throw new Falha("RESET_D1=1 não funciona com o banco remoto: o deploy nunca apaga contas e compras. Nada foi alterado.");
    }
    console.log("\nRESET_D1=1: apagando o banco local.");
    rodarArquivo("sql/reset.sql");
  }

  const lerColunas = () => {
    // Tabelas internas do SQLite e do D1 não contam: banco novo já vem com elas.
    const tabelas = consultar("SELECT name FROM sqlite_master WHERE type = 'table'")[0]
      .map((t) => t.name)
      .filter((t) => /^\w+$/.test(t) && !/^(sqlite_|_cf_|d1_)/.test(t));
    if (!tabelas.length) return {};
    // Um comando só: cada chamada ao banco remoto leva segundos.
    const infos = consultar(tabelas.map((t) => `PRAGMA table_info(${t})`).join("; "));
    if (infos.length !== tabelas.length) throw new Falha("O D1 não listou todas as tabelas. Nada foi alterado.");
    return Object.fromEntries(tabelas.map((t, i) => [t, infos[i].map((c) => c.name)]));
  };

  const esperada = versaoDoSchema();
  const migracoes = listarMigracoes(readdirSync("sql/migracoes"));
  const colunasPorTabela = lerColunas();
  const versaoGravada = colunasPorTabela.schema_meta
    ? consultar("SELECT versao FROM schema_meta WHERE id = 1")[0][0]?.versao ?? ""
    : "";
  const plano = planoDoSchema({ colunasPorTabela, versaoGravada, esperada, migracoes });

  if (plano.acao === "parar") {
    throw new Falha(
      `O D1 ${BANCO} não pode ser atualizado sozinho: ${plano.motivo}.\nNada foi alterado e nada foi apagado. ` +
        "Confira o banco à mão antes de tentar de novo" +
        (onde === "--local" ? ", ou rode RESET_D1=1 ./deploy.sh local para refazer só o banco local." : "."),
    );
  }
  if (plano.acao === "nada") console.log(`\nSchema D1 ${esperada} já está aplicado.`);
  if (plano.acao === "criar") {
    console.log(`\nD1 vazio: criando ${esperada}.`);
    rodarArquivo("sql/schema.sql");
  }
  if (plano.acao === "migrar") {
    console.log(`\nMigrando o D1 de ${versaoGravada} para ${esperada}. Nenhum dado é apagado.`);
    for (const { arquivo } of plano.passos) conferirMigracao(readFileSync(`sql/migracoes/${arquivo}`, "utf8"), arquivo);
    for (const { arquivo } of plano.passos) {
      console.log(`Aplicando ${arquivo}`);
      rodarArquivo(`sql/migracoes/${arquivo}`);
    }
  }
  if (plano.acao !== "nada") {
    // A versão só é gravada depois de conferir a estrutura: interrompido no meio, o próximo apply retoma.
    const faltam = colunasQueFaltam(numeroDaVersao(esperada), lerColunas());
    if (faltam.length) throw new Falha(`Depois da atualização ainda falta ${faltam.join(", ")}. A versão não foi gravada.`);
    executar(
      d1(
        "--command",
        `INSERT INTO schema_meta (id, versao, aplicada_em) VALUES (1, '${esperada}', unixepoch())
         ON CONFLICT(id) DO UPDATE SET versao = excluded.versao, aplicada_em = excluded.aplicada_em`,
      ),
      { ...opcoes, silencioso: true },
    );
  }

  const nova = readFileSync("sql/carga.impressao", "utf8").trim();
  if (consultar("SELECT impressao FROM carga_aplicada")[0].some((c) => c.impressao === nova)) {
    console.log(`Carga ${nova} já está no banco.`);
  } else {
    console.log(`Aplicando a carga ${nova}`);
    rodarArquivo("sql/carga.sql");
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

/** O namespace precisa existir com o nome do projeto. O deploy não cria nem apaga KV. */
async function acharKv(conta) {
  const lista = await cloudflare("GET", `/accounts/${conta.id}/storage/kv/namespaces?per_page=100`);
  const id = lista.find((n) => n.title === KV)?.id;
  if (!id) throw new Falha(`Não achei o KV ${KV} nesta conta. Crie com: npx wrangler kv namespace create ${KV}`);
  return id;
}

/** Troca os ids em branco: o do D1 e, nas linhas do bloco de KV, o do namespace. */
export function comIdentificadores(texto, banco, kv) {
  return texto
    .replace(/(database_id\s*=\s*)"[^"]*"/, `$1"${banco}"`)
    .replace(/^((?:preview_)?id\s*=\s*)"0{8}-[-0]+[01]"/gm, `$1"${kv}"`);
}

async function plan() {
  const recursos = conferirConfig(readFileSync(CONFIG, "utf8"));
  const conta = await escolherConta();
  const s = await situacao(conta);
  console.log(`PLANO (nada é alterado)
Conta: ${conta.name}

Será alterado:
  Worker ${WORKER}: ${s.worker ? "existe, recebe a nova versão" : "será criado"} (só em workers.dev)
  D1 ${BANCO}: ${s.banco ? "existe; recebe só migrações aditivas (nada é apagado) e a carga" : "será criado"}
  Segredos do Worker: MOCK_WEBHOOK_SECRET, ADMIN_BOOTSTRAP_CODE e GEOMARKET_DATA_KEY (se informado)
  Schema esperado: ${existsSync("sql/schema.versao") ? readFileSync("sql/schema.versao", "utf8").trim() : "?"}

Não será alterado:
  ${s.outros} Worker(s) sem o prefixo ${PREFIXO}
  KV ${KV}: só é ligado ao Worker; o conteúdo não muda
  Pages, DNS, zonas, Access, cobrança e R2: este pacote não chama essas APIs

OK: ${recursos.length} recursos, todos com o prefixo ${PREFIXO}.
Próximo passo: CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply`);
}

async function apply() {
  const base = readFileSync(CONFIG, "utf8");
  conferirConfig(base);
  garantirWrangler();
  exigirWrangler4();
  const conta = await escolherConta();
  let { banco } = await situacao(conta);
  console.log(`Conta: ${conta.name}`);
  if (!banco) {
    banco = (await cloudflare("POST", `/accounts/${conta.id}/d1/database`, { name: BANCO })).uuid;
    console.log(`D1 ${BANCO} criado.`);
  }

  const kv = await acharKv(conta);

  // Só identificadores: nenhum segredo entra neste arquivo.
  writeFileSync(
    CONFIG_REAL,
    comIdentificadores(base, banco, kv).replace("[vars]", `[vars]\nCF_ACCOUNT_ID = "${conta.id}"`),
  );
  const config = ["--config", CONFIG_REAL];
  // Falha aqui (ex.: wrangler 3 + run_worker_first) antes de tocar no banco.
  validarConfigAntesDoD1(conta, config);
  prepararBanco("--remote", { conta, config });

  console.log("\nSegredos do Worker");
  wrangler(["secret", "put", "MOCK_WEBHOOK_SECRET", ...config], {
    conta,
    entrada: randomBytes(32).toString("hex"),
  });
  const chave = process.env.GEOMARKET_DATA_KEY;
  if (chave) {
    if (!/^[0-9a-fA-F]{64}$/.test(chave)) throw new Falha("GEOMARKET_DATA_KEY deve ter 64 hex.");
    wrangler(["secret", "put", "GEOMARKET_DATA_KEY", ...config], { conta, entrada: chave });
  } else {
    console.log("Aviso: sem GEOMARKET_DATA_KEY no ambiente — compras que leem privado falharão até gravar o segredo.");
  }
  if (process.env.GITHUB_DATA_TOKEN && process.env.GITHUB_DATA_REPO) {
    wrangler(["secret", "put", "GITHUB_DATA_TOKEN", ...config], {
      conta,
      entrada: process.env.GITHUB_DATA_TOKEN,
    });
    // Repo é var, não secret — mas o apply não edita vars além do CF_ACCOUNT_ID; documentado no README.
    console.log(`GitHub dados: use GITHUB_DATA_REPO=${process.env.GITHUB_DATA_REPO} no Dashboard (vars).`);
  }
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

/** Compacta linhas crescentes (mesmo algoritmo de @infotech/core) para a prévia/compra. */
function compactar(numeros) {
  const bytes = [];
  let anterior = 0;
  for (const x of numeros) {
    let d = x - anterior;
    if (d < 0) throw new Error("linhas fora de ordem");
    anterior = x;
    while (d > 127) {
      bytes.push((d & 127) | 128);
      d = Math.floor(d / 128);
    }
    bytes.push(d);
  }
  return Buffer.from(bytes).toString("base64");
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
      const msg = await fn();
      if (typeof msg === "string" && msg.startsWith("PULADO")) {
        console.log(`PULADO ${nome}: ${msg}`);
      } else {
        console.log(`OK     ${nome}: ${msg}`);
      }
    } catch (e) {
      falhas++;
      console.log(`FALHOU ${nome}: ${e.message}`);
    }
  };
  /** 401 com entrar:true = login por e-mail ativo (não é falha do smoke). */
  const pedirJson = async (caminho, corpo) => {
    const r = await pedir(caminho, corpo);
    const texto = await r.text();
    let corpoJson = null;
    try {
      corpoJson = texto ? JSON.parse(texto) : null;
    } catch {
      corpoJson = null;
    }
    return { status: r.status, ok: r.ok, texto, json: corpoJson };
  };
  const loginPorEmail = (r) =>
    r.status === 401 && r.json && (r.json.entrar === true || /e-mail/i.test(String(r.json.error || "")));

  /** Após upload de ~16k assets, alguns caminhos 404 por ~1 min. Espera até 3 min. */
  const esperarAssets = async () => {
    const prazo = Date.now() + 3 * 60_000;
    let tentativa = 0;
    while (true) {
      tentativa++;
      try {
        const home = await pedir("/");
        const html = await home.text();
        if (home.status !== 200 || !/Geo Market|Info Tech/i.test(html)) {
          throw new Error(`início HTTP ${home.status}`);
        }
        const atual = await json("/dados/atual.json");
        if (!atual?.versao || !atual?.dados) throw new Error("atual.json incompleto");
        const br = await pedir(`${atual.dados}/br.json`);
        if (br.status !== 200) throw new Error(`br.json HTTP ${br.status}`);
        console.log(`OK     assets prontos (tentativa ${tentativa})`);
        return;
      } catch (e) {
        if (Date.now() >= prazo) throw new Falha(`Assets não propagaram em 3 min: ${e.message}`);
        const falta = Math.max(1, Math.ceil((prazo - Date.now()) / 1000));
        console.log(`… assets ainda propagando (${e.message}); nova tentativa em 5s (resta ~${falta}s)`);
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
  };
  await esperarAssets();

  let versao;
  let linhas;
  let compra;
  let cnpj;
  await testar("início", async () => {
    const r = await pedir("/");
    const html = await r.text();
    exigir(r.status === 200 && /Geo Market|Info Tech/i.test(html), `HTTP ${r.status}`);
    return "página no ar";
  });
  await testar("dados públicos", async () => {
    const atual = await json("/dados/atual.json");
    versao = atual.versao;
    const br = await json(`${atual.dados}/br.json`);
    exigir(br.ufs?.SP?.v > 0, "SP sem empresas no br.json");
    const div = await json(`${atual.dados}/s/SP/56.json`);
    const i = div.n.findIndex((n) => n > 0);
    exigir(i >= 0, "divisão 56 sem linhas em SP");
    linhas = compactar([div.l[i]]);
    return `${br.ufs.SP.v.toLocaleString("pt-BR")} empresas em SP; linha de teste ${div.l[i]}`;
  });
  await testar("página de cidade", async () => {
    const redireciona = await pedir("/cidades/sao-paulo");
    exigir(redireciona.status === 301, `atalho devolveu ${redireciona.status}`);
    const r = await pedir("/cidades/sp/sao-paulo");
    const html = await r.text();
    exigir(r.status === 200 && /São Paulo/i.test(html), `HTTP ${r.status}`);
    return "São Paulo (atalho 301 → /cidades/sp/sao-paulo)";
  });
  await testar("prévia", async () => {
    const r = await json(`/api/previa?uf=SP&l=${encodeURIComponent(linhas)}&q=smoke&dv=56&total=1`);
    exigir(r.empresas?.length >= 1, "prévia vazia");
    exigir(!/\d{14}/.test(JSON.stringify(r)), "prévia vazou CNPJ completo");
    return `${r.empresas.length} nome(s) mascarado(s)`;
  });
  let loginEmailAtivo = false;
  await testar("login por e-mail (401 entrar)", async () => {
    // /v1/carteira chama garantirConta — 401+entrar:true quando EMAIL_PROVIDER está ativo.
    const r = await pedirJson("/v1/carteira");
    if (loginPorEmail(r)) {
      loginEmailAtivo = true;
      exigir(r.json?.entrar === true, "401 sem entrar:true");
      return "401 com entrar:true (EMAIL_PROVIDER ativo)";
    }
    exigir(r.ok, `carteira HTTP ${r.status}: ${r.texto.slice(0, 120)}`);
    return "login por e-mail não exigido nesta API";
  });
  await testar("Pix simulado", async () => {
    if (loginEmailAtivo) {
      return "PULADO (login por e-mail ativo)";
    }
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
    if (loginEmailAtivo) {
      return "PULADO (login por e-mail ativo)";
    }
    const r = await json("/v1/compras", {
      versao,
      itens: [{ uf: "SP", nivel: "essencial", linhas }],
      idem: `smoke-${randomBytes(8).toString("hex")}`,
    });
    compra = r.compra.id;
    exigir(r.compra.creditos >= 1, `cobrou ${r.compra.creditos}`);
    return `${r.compra.qtd} empresa(s), ${r.compra.creditos} crédito(s), saldo ${r.saldo}`;
  });
  await testar("arquivo por partes", async () => {
    if (loginEmailAtivo || !compra) {
      return "PULADO (login por e-mail ativo)";
    }
    const parte = await json(`/v1/compras/${compra}/parte?n=0`);
    exigir(parte.empresas?.length >= 1, "parte sem empresas");
    const iCnpj = parte.colunas.indexOf("CNPJ");
    exigir(iCnpj >= 0, "coluna CNPJ ausente");
    cnpj = String(parte.empresas[0][iCnpj] ?? "").replace(/\D/g, "");
    exigir(cnpj.length === 14, `CNPJ inválido: ${cnpj}`);
    return `${parte.empresas.length} empresa(s) na parte 0 de ${parte.partes}`;
  });
  await testar("compra é privada", async () => {
    if (loginEmailAtivo || !compra) {
      return "PULADO (login por e-mail ativo)";
    }
    const r = await pedir(`/v1/compras/${compra}/parte?n=0`, null, { anonimo: true });
    exigir(r.status === 401 || r.status === 404, `outro visitante recebeu HTTP ${r.status}`);
    return `outro visitante recebe ${r.status}`;
  });
  await testar("minha base", async () => {
    if (loginEmailAtivo || !cnpj) {
      return "PULADO (login por e-mail ativo)";
    }
    const r = await json("/v1/dedupe", { cnpjs: [cnpj] });
    exigir(r.validos === 1 && r.etiquetas, "não etiquetou a empresa comprada");
    return "etiqueta gerada para o CNPJ comprado";
  });
  await testar("consultor", async () => {
    const fatos = "Em Campinas (SP) há 3.200 empresas de alimentação com telefone na base atual.";
    const r = await json("/v1/ia/mensagens", {
      mensagem: "Quantos restaurantes há em Campinas?",
      fatos,
    });
    // Sem cota de IA o Worker devolve modo "dados" e o navegador mostra os fatos; isso é esperado.
    if (r.modo === "ia") {
      exigir(/Campinas/i.test(r.resposta) && /\d/.test(r.resposta), String(r.resposta));
      return "respondeu com IA";
    }
    exigir(r.modo === "dados", `modo inesperado: ${r.modo}`);
    return `IA desligada/limitada (${r.motivo}); fatos ficam no cliente`;
  });
  await testar("admin fechado", async () => {
    exigir((await pedir("/admin")).status === 200, "página fora do ar");
    const painel = await pedir("/api/admin/painel");
    exigir(painel.status === 401, `painel sem login devolveu ${painel.status}`);
    const errado = await pedir("/api/admin/entrar", { email: "infotech.business.ia@gmail.com", codigo: "ERRADO" });
    exigir(errado.status === 401, `código errado devolveu ${errado.status}`);
    return "sem login não há painel";
  });
  await testar("privado bloqueado", async () => {
    const r = await pedir(`/privado/${versao}/SP/indice.bin`);
    exigir(r.status === 404, `privado acessível: ${r.status}`);
    return "/privado responde 404";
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
