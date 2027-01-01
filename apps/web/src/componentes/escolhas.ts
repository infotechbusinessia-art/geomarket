import { nomeDoSetor, opcoesDeSetor, UFS, type Brasil, type Categoria, type Cidades, type Cnae, type SubtipoPublico } from "@infotech/core";
import type { Consulta } from "../lib/consulta";
import { capitalizar, empresas } from "../lib/formato";
import type { Opcao } from "./Seletor";

/** Estados e depois cidades. O valor é a sigla ou o código do IBGE. */
export function opcoesLugar(br: Brasil, c: Cidades): Opcao[] {
  const ufs = Object.entries(UFS)
    .filter(([uf]) => br.ufs[uf])
    .map(([uf, { nome }]) => ({ valor: uf, nome: `Todo o estado: ${nome}`, busca: uf, quantidade: br.ufs[uf]!.v }))
    .sort((a, b) => b.quantidade - a.quantidade);
  let i = 0;
  const cidades = c.uf.flatMap(([uf, n]) => {
    const nomes = Array.from({ length: n }, (_, k) => ({
      valor: String(c.ib[i + k]),
      nome: `${c.nome[i + k]}, ${uf}`,
      quantidade: c.v[i + k]!,
      recuada: true,
    }));
    i += n;
    return nomes;
  });
  return [...ufs, ...cidades.sort((a, b) => b.quantidade - a.quantidade)];
}

export function nomeDoLugar(c: Pick<Consulta, "uf" | "cidade">, cidades: Cidades | null): string {
  if (c.cidade !== null && cidades) {
    const i = cidades.ib.indexOf(c.cidade);
    if (i >= 0) return `${cidades.nome[i]}, ${c.uf}`;
  }
  return UFS[c.uf]?.nome ?? c.uf;
}

export function opcoesCategoria(categorias: readonly Categoria[]): Opcao[] {
  return [
    { valor: "", nome: "Não informar", busca: "nada outro" },
    ...categorias.map((k) => ({ valor: k.id, nome: k.nome, busca: [k.grupo, ...k.palavras].join(" ") })),
  ];
}

export const AUTOMATICO = "auto";
export const TODOS = "todos";

/** Quem o cliente procura: quem compra o que ele vende, todos os setores ou um setor específico. */
export function opcoesPublico(c: Cnae, categoria: Categoria | null): Opcao[] {
  const compradores = categoria?.compradores.length
    ? [{ valor: AUTOMATICO, nome: `Quem compra ${categoria.nome.toLowerCase()}`, busca: "comprador automatico" }]
    : [];
  return [
    ...compradores,
    { valor: TODOS, nome: "Todos os setores" },
    ...opcoesDeSetor(c).map((s) => ({ valor: s.codigo, nome: s.nome, busca: `${s.apelidos} ${s.codigo}`, recuada: s.codigo.length > 2 })),
  ];
}

export function nomeDoPublico(c: Consulta, categoria: Categoria | null, cnae: Cnae, tipos: readonly SubtipoPublico[] = []): string {
  if (c.sub.length) {
    const nomes = c.sub.map((s) => tipos.find((t) => t.chave === s)?.nome ?? "Tipo que não existe nesta base");
    return nomes.length <= 2 ? nomes.join(" e ") : `${nomes.length} tipos de negócio`;
  }
  if (c.setores.length === 1) return nomeDoSetor(cnae, c.setores[0]!) ?? "Setor escolhido";
  if (c.setores.length) return `${c.setores.length} setores`;
  return categoria?.compradores.length && !c.todos ? `Quem compra ${categoria.nome.toLowerCase()}` : "Todos os setores";
}

export function nomeDaArea({ area }: Consulta, bairros?: readonly string[]): string | null {
  if (area.tipo === "raio") return `raio de ${area.km.toLocaleString("pt-BR")} km`;
  if (area.tipo === "poligono") return "área desenhada";
  if (area.tipo === "setores") return `${area.si.length} ${area.si.length === 1 ? "setor censitário" : "setores censitários"}`;
  if (area.tipo === "bairros") {
    if (bairros && area.bi.length <= 2) return area.bi.map((b) => capitalizar(bairros[b] ?? "bairro")).join(" e ");
    return `${area.bi.length} bairros`;
  }
  return null;
}

export const tituloDaBusca = (publico: string, lugar: string, area: string | null) => [publico, lugar, area].filter(Boolean).join(" · ");
export const resumoDaBusca = (n: number, titulo: string) => `${empresas(n)}: ${titulo}`;

/** Valor de um bairro na lista do "Onde": bairro:UF:cidade:índice. */
export const valorDoBairro = (uf: string, cidade: number, bi: number) => "bairro:" + uf + ":" + cidade + ":" + bi;

export function lerBairro(v: string): { uf: string; cidade: number; bi: number } | null {
  const m = /^bairro:([A-Z]{2}):(\d{7}):(\d+)$/.exec(v);
  return m ? { uf: m[1]!, cidade: Number(m[2]), bi: Number(m[3]) } : null;
}

/** Bairros da cidade escolhida, para achar um bairro pelo nome no "Onde". */
export function opcoesDeBairro(uf: string, cidade: number, nomeCidade: string, nomes: readonly string[]): Opcao[] {
  return nomes.flatMap((nome, bi) =>
    nome && nome.trim()
      ? [{ valor: valorDoBairro(uf, cidade, bi), nome: capitalizar(nome) + ", " + nomeCidade + ", " + uf + " (bairro)", recuada: true }]
      : [],
  );
}
