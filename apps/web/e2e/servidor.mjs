// Site pronto (dist) + Worker de verdade com banco em memória e dados inventados, para conferir as telas no navegador.
// Não usa rede, conta nem dado real: o pacote é o de fixtures/ e o e-mail do admin é fictício.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as criarVite } from "vite";

const web = join(fileURLToPath(import.meta.url), "..", "..");
const dist = join(web, "dist");
const ADMIN = "dono@exemplo.com.br";
const ROBO = "robo-de-mentira-com-24-letras";
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
/** A mesma política de segurança do site no ar. */
const CSP = /Content-Security-Policy: (.*)/.exec(readFileSync(join(web, "public", "_headers"), "utf8"))[1];

function lerArquivo(caminho) {
  for (const x of [caminho === "/" ? "/index.html" : caminho, `${caminho}.html`]) {
    if (x.includes("..")) return null;
    try {
      return { corpo: readFileSync(join(dist, x)), tipo: TIPOS[extname(x)] ?? "application/octet-stream" };
    } catch {
      // tenta o próximo
    }
  }
  return null;
}

export async function subir(porta = 0) {
  const vite = await criarVite({ root: web, configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
  const apoio = await vite.ssrLoadModule(join(web, "..", "api", "tests", "apoio.ts"));
  const { lerRegistros } = await vite.ssrLoadModule(join(web, "..", "api", "src", "dados", "registros.ts"));
  const { app, env } = apoio.montar({ ADMIN_EMAILS: ADMIN, ROBO_TOKEN: ROBO, PUBLIC_RATE_LIMIT_PER_MIN: "100000" });

  let n = 0;
  const servidor = createServer(async (req, res) => {
    const partes = [];
    for await (const p of req) partes.push(p);
    const { pathname } = new URL(req.url, "http://x");
    if (!/^\/(v1|api|health)\b/.test(pathname)) {
      const a = lerArquivo(pathname) ?? lerArquivo("/404");
      res.writeHead(lerArquivo(pathname) ? 200 : 404, { "content-type": a.tipo, "content-security-policy": CSP });
      return res.end(a.corpo);
    }
    // Cada pedido vem de um endereço: dezenas de telas juntas não podem esbarrar no limite por minuto.
    const headers = { ...req.headers, "cf-connecting-ip": `10.0.${(n >> 8) & 255}.${n++ & 255}` };
    const r = await app.request(`https://geomarket.teste${req.url}`, { method: req.method, headers, body: partes.length ? Buffer.concat(partes) : undefined }, env);
    res.writeHead(r.status, { ...Object.fromEntries(r.headers), "set-cookie": r.headers.getSetCookie() });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((pronto) => servidor.listen(porta, "127.0.0.1", pronto));
  const url = `http://localhost:${servidor.address().port}`;
  const fechar = async () => {
    servidor.close();
    servidor.closeAllConnections();
    await vite.close();
  };
  await semear({ app, env, lerRegistros, versao: apoio.VERSAO });
  return { url, fechar, apoio, admin: { email: ADMIN, codigo: apoio.CODIGO_ADMIN } };
}

/** O que os robôs mandariam: empresas em todas as situações que o painel precisa mostrar. */
async function semear({ app, env, lerRegistros, versao }) {
  const linhas = Array.from({ length: 90 }, (_, i) => i).filter((i) => i % 9 !== 4);
  const registros = [];
  for (let i = 0; i < linhas.length; i += 20) registros.push(...(await lerRegistros(env, versao, "SP", linhas.slice(i, i + 20))));
  const agora = Math.floor(Date.now() / 1000);
  const empresas = registros.filter((r) => !r.pn).map((r, k) => {
    const em = agora - k * 7200;
    const completa = k % 4 === 0;
    const frentes = [{ frente: "A", estado: k % 5 === 4 ? "pendente" : k % 7 === 3 ? "achou" : "nao_achou", fonte: "CEIS, CNEP e PGFN", em, dados: { listas: k % 7 === 3 ? ["CEIS"] : [] } }];
    if (k % 3 !== 2) frentes.push({ frente: "B", estado: completa ? "achou" : "nao_achou", fonte: "OpenStreetMap", url: completa ? "https://empresa.com.br/" : undefined, em: em + 60, motivo: completa ? "" : "nenhum endereço encontrado", dados: completa ? { instagram: "https://instagram.com/casa", link_bio: "https://linktr.ee/casa", horario: "Seg a sáb, 11h às 23h" } : undefined });
    if (k % 2 === 0) frentes.push({ frente: "C", estado: completa ? "achou" : k % 6 === 0 ? "bloqueada" : "erro", fonte: "site da empresa", url: completa ? "https://empresa.com.br/cardapio" : undefined, em: em + 120, motivo: completa ? "" : "o site demorou demais para responder", dados: completa ? { resumo: "Pizzas assadas em forno a lenha.", cozinha: "Italiana", cardapio: { itens: [{ n: "Pizza margherita", p: 49.9 }, { n: "Pizza calabresa", p: 45 }, { n: "Suco de laranja" }] }, preco: { min: 45, max: 49.9, mediana: 47.45 }, cardapio_link: "https://www.ifood.com.br/delivery/casa" } : undefined });
    if (completa) frentes.push({ frente: "D", estado: "achou", fonte: "sites de avaliação", em: em + 180, dados: { nota: 4.4, avaliacoes: 120 } });
    return {
      cnpj: r.cnpj, linha: r.linha, uf: "SP", municipio: r.municipio, cnae: r.cnae, nome: r.fantasia || r.razao, pn: false, frentes,
      sancao: k % 7 === 3, divida: k % 11 === 5,
      ...(completa && { site: "https://empresa.com.br/", cardapio_url: "https://empresa.com.br/cardapio", cardapio_itens: 3, preco_faixa: 2, nota: 4.4, avaliacoes: 120 }),
      ...(r.cnae.startsWith("5611") && { subtipo: { id: 2, conf: k % 3 === 1 ? 45 : 82, origem: k % 3 === 1 ? "cnae" : "site" } }),
    };
  });
  const robo = async (rota, corpo) => {
    const r = await app.request(`https://geomarket.teste${rota}`, { method: "POST", headers: { authorization: `Bearer ${ROBO}`, "content-type": "application/json" }, body: JSON.stringify(corpo) }, env);
    if (!r.ok) throw new Error(`${rota}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  for (let i = 0; i < empresas.length; i += 40) {
    const r = await robo("/api/robos/enriquecimento", { versao, empresas: empresas.slice(i, i + 40) });
    if (r.recusadas?.length) console.warn("recusadas", r.recusadas);
  }
  for (const [id, estado] of [["1001-1", "ok"], ["1002-1", "erro"]]) {
    await robo("/api/robos/execucao", {
      id, uf: "SP", inicio: agora - 5400, fim: agora - 1800, estado,
      resumo: {
        uso: { tavily: 26, tavily_esgotada: false, autoteste: 2 },
        A: { achados: 12, estado: "ok", fila: 340 }, B: { achados: 31, estado: "ok", fila: 1200 },
        C: { achados: 9, estado: estado === "ok" ? "ok" : "quebrada", detalhe: estado === "ok" ? "" : "disjuntor aberto", fila: 2200, chamadas_ia: 42, respostas_ok: 30, erros_ia: 12, ultimo_erro_ia: "HTTP 429", provedor_usado: "gemini", com_cardapio: 9, disjuntor: estado === "ok" ? "" : "gemini: desligado após falhas repetidas" },
        D: { achados: 14, estado: "ok", fila: 800 },
      },
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await subir(Number(process.env.PORTA ?? 4180));
  console.log(`Aberto em ${s.url}. Admin fictício: ${s.admin.email}, código ${s.admin.codigo}`);
}
