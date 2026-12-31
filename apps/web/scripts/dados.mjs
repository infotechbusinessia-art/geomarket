// Onde está o pacote de dados e como ele entra no site. Usa links físicos: o pacote do Brasil tem 1,4 GB.
import { existsSync, linkSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** Estado do pipeline, sem uso no site. */
const FORA = new Set(["ufs.json", "privado"]);

/**
 * GEOMARKET_PACOTE aponta para um mês gerado pelo pipeline (…/pacotes/2026-11). Sem ela, vale o mês mais novo
 * de ~/geomarket-dados e, na falta dele, o pacote pequeno de teste do repositório.
 */
export function acharPacote() {
  const meses = join(process.env.GEOMARKET_DADOS ?? join(homedir(), "geomarket-dados"), "pacotes");
  const mes = existsSync(meses) && readdirSync(meses).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort().at(-1);
  const pasta = process.env.GEOMARKET_PACOTE ?? (mes ? join(meses, mes) : join(repo, "fixtures", "pacote"));
  if (existsSync(join(pasta, "dados", "atual.json"))) {
    const { versao } = JSON.parse(readFileSync(join(pasta, "dados", "atual.json"), "utf8"));
    return { versao, publico: join(pasta, "dados", versao), privado: join(pasta, "privado", versao) };
  }
  const { versao } = JSON.parse(readFileSync(join(pasta, "br.json"), "utf8"));
  return { versao, publico: pasta, privado: join(pasta, "privado") };
}

function ligar(de, para, fora = new Set()) {
  mkdirSync(para, { recursive: true });
  let n = 0;
  for (const item of readdirSync(de, { withFileTypes: true })) {
    if (fora.has(item.name)) continue;
    const [a, b] = [join(de, item.name), join(para, item.name)];
    if (item.isDirectory()) n += ligar(a, b);
    else {
      try {
        linkSync(a, b);
      } catch {
        copyFileSync(a, b);
      }
      n++;
    }
  }
  return n;
}

/**
 * Pasta pública da base. O navegador guarda esses arquivos por um ano, então um formato novo do mesmo mês precisa
 * de outro endereço. A versão, que os pedidos e os contatos usam, continua sendo o mês.
 */
export const pastaDe = (versao, br) => (br.bytes_por_linha > 16 ? `${versao}-s5` : versao);

/** Põe os dados públicos em dist/dados/{pasta} e os cifrados em dist/privado/{mês}. */
export function colocarDados(dist) {
  const p = acharPacote();
  for (const x of ["dados", "privado"]) rmSync(join(dist, x), { recursive: true, force: true });
  const pasta = pastaDe(p.versao, JSON.parse(readFileSync(join(p.publico, "br.json"), "utf8")));
  let n = ligar(p.publico, join(dist, "dados", pasta), FORA);
  if (process.env.SEM_PRIVADO !== "1") n += ligar(p.privado, join(dist, "privado", p.versao));
  writeFileSync(join(dist, "dados", "atual.json"), JSON.stringify({ versao: p.versao, dados: `/dados/${pasta}` }));
  return { ...p, pasta, arquivos: n + 1 };
}
