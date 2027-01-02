import { UFS, type Categoria, type Cnae, type Consumo, type Brasil, type Estado, type Municipio } from "@infotech/core";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { espera } from "./App";
import { Layout } from "./componentes/Layout";
import { buscarNaArea, contarPorMunicipio, mesDaBase, porBairro } from "./lib/busca";
import { lerConsulta } from "./lib/consulta";
import { calcularExemplo, definirExemplo, type Exemplo } from "./lib/exemplo";
import { empresas } from "./lib/formato";
import { brasil, categorias, cnae, consumo, esquecer, estado, municipio } from "./lib/pacote";
import { Ajuda } from "./paginas/Ajuda";
import { Estados, PaginaDaCidade, PaginaDoEstado, PaginaDoSegmento, proximas, SEGMENTOS, type NumerosDoSegmento } from "./paginas/Cidades";
import { Inicio } from "./paginas/Inicio";
import { NaoEncontrada } from "./paginas/NaoEncontrada";
import { Privacidade } from "./paginas/Privacidade";
import { Robo } from "./paginas/Robo";
import { Termos } from "./paginas/Termos";
import { MARCA, ROTAS, tituloDe } from "./rotas";

export type PaginaPronta = {
  arquivo: string;
  titulo: string;
  descricao: string;
  corpo: string;
  indexar: boolean;
  /** Páginas de cidade não carregam JavaScript. */
  script: boolean;
  exemplo?: Exemplo;
};

/** Com menos empresas que isso, a página não tem conteúdo que valha indexar. */
const MINIMO_CIDADE = 20;
const MINIMO_SEGMENTO = 10;
/** Cidade × segmento só para as maiores: cabe no limite de arquivos do plano grátis junto com os dados. */
const CIDADES_COM_SEGMENTO = 200;

const PRONTAS: Record<string, () => JSX.Element> = {
  "/": () => <Inicio />,
  "/ajuda": () => <Ajuda />,
  "/termos": () => <Termos />,
  "/privacidade": () => <Privacidade />,
  "/robo": () => <Robo />,
};

function desenhar(caminho: string, conteudo: JSX.Element, estatica = false): string {
  return renderToStaticMarkup(
    <StaticRouter location={caminho}>
      <Layout estatica={estatica}>{conteudo}</Layout>
    </StaticRouter>,
  );
}

const semScript = (arquivo: string, titulo: string, descricao: string, conteudo: JSX.Element, indexar = true): PaginaPronta => ({
  arquivo,
  titulo: `${titulo} | ${MARCA}`,
  descricao,
  corpo: desenhar(`/${arquivo.replace(/\.html$/, "")}`, conteudo, true),
  indexar,
  script: false,
});

/** Usada só no build, por scripts/gerar-paginas.mjs, que troca o `fetch` por leitura do disco. */
export async function* gerarPaginas(): AsyncGenerator<PaginaPronta> {
  const exemplo = await calcularExemplo();
  definirExemplo(exemplo);
  for (const r of ROTAS) {
    yield {
      arquivo: r.caminho === "/" ? "index.html" : `${r.caminho.slice(1)}.html`,
      titulo: tituloDe(r.caminho),
      descricao: r.descricao,
      corpo: desenhar(r.caminho, PRONTAS[r.caminho]?.() ?? espera),
      indexar: !r.privada,
      script: true,
      ...(r.caminho === "/" && { exemplo }),
    };
  }
  yield {
    arquivo: "404.html",
    titulo: tituloDe("/404"),
    descricao: "Página não encontrada.",
    corpo: desenhar("/404", <NaoEncontrada />, true),
    indexar: false,
    script: false,
  };

  const [br, cn, ks, tabela] = await Promise.all([brasil(), cnae(), categorias(), consumo()]);
  yield semScript("cidades.html", "Empresas por estado e cidade", "Quantas empresas ativas há em cada cidade do Brasil, por setor e bairro.", <Estados br={br} />);
  const todas = await Promise.all(Object.keys(br.ufs).map(estado));
  const corte = todas.flatMap((e) => e.v).sort((a, b) => b - a)[CIDADES_COM_SEGMENTO - 1] ?? 0;
  for (const e of todas) yield* paginasDoEstado(e, { br, cnae: cn, categorias: ks, consumo: tabela }, corte);
}

type Comum = { br: Brasil; cnae: Cnae; categorias: Categoria[]; consumo: Consumo };

async function* paginasDoEstado(e: Estado, comum: Comum, corte: number): AsyncGenerator<PaginaPronta> {
  const pasta = `cidades/${e.uf.toLowerCase()}`;
  const { nome: nomeUf } = UFS[e.uf]!;
  yield semScript(
    `${pasta}.html`,
    `Empresas em ${nomeUf}, por cidade`,
    `${empresas(comum.br.ufs[e.uf]!.v)} em ${nomeUf}, cidade por cidade. Dados da Receita Federal.`,
    <PaginaDoEstado e={e} br={comum.br} />,
  );
  const contagens = await Promise.all(SEGMENTOS.map(async (s) => ({ s, n: (await contarPorMunicipio(e.uf, [s.codigo])).n })));
  for (let i = 0; i < e.ib.length; i++) {
    const m = await municipio(e, i);
    const nome = e.nome[i]!;
    const segmentos: Array<{ s: (typeof SEGMENTOS)[number]; numeros: NumerosDoSegmento }> = [];
    if (e.v[i]! >= corte) {
      for (const { s, n } of contagens) {
        const numeros = await numerosDoSegmento(e, i, m, s.codigo, n, comum.br.versao);
        if (numeros.total >= MINIMO_SEGMENTO) segmentos.push({ s, numeros });
      }
    }
    const lista = segmentos.map(({ s, numeros }) => ({ ...s, n: numeros.total }));
    yield semScript(
      `${pasta}/${e.slug[i]}.html`,
      `Empresas em ${nome} (${e.uf})`,
      `${empresas(e.v[i]!)} em ${nome} por setor e bairro, quanto as famílias gastam e quantos concorrentes há. Dados da Receita Federal e do IBGE.`,
      <PaginaDaCidade e={e} i={i} m={m} {...comum} segmentos={lista} />,
      e.v[i]! >= MINIMO_CIDADE,
    );
    for (const { s, numeros } of segmentos) {
      const doSegmento = contagens.find((c) => c.s === s)!.n;
      yield semScript(
        `${pasta}/${e.slug[i]}/${s.slug}.html`,
        `${s.nome} em ${nome} (${e.uf})`,
        `${empresas(numeros.total)} em ${nome}: bairros com mais ${s.nome.toLowerCase()}, abertas no último ano e quantas têm telefone e e-mail.`,
        <PaginaDoSegmento
          e={e}
          i={i}
          m={m}
          br={comum.br}
          s={s}
          n={numeros}
          outros={lista.filter((x) => x.slug !== s.slug)}
          vizinhas={proximas(e, i).map((j) => ({ i: j, n: doSegmento[j]! })).filter((v) => v.n > 0)}
        />,
      );
    }
  }
  esquecer(`m/${e.uf}-`);
}

async function numerosDoSegmento(e: Estado, i: number, m: Municipio, codigo: string, porCidade: Uint32Array, versao: string): Promise<NumerosDoSegmento> {
  const a = await buscarNaArea(lerConsulta(new URLSearchParams({ uf: e.uf, cidade: String(e.ib[i]), setor: codigo })), Infinity);
  const n = porBairro(a, i, m.b.n.length);
  const hoje = mesDaBase(versao);
  let novas = 0;
  for (let k = 0; k < a.total; k++) if (hoje - a.grupos[a.g[k]!]!.seg.ab[a.i[k]!]! <= 12) novas++;
  return {
    total: a.total,
    telefone: a.telefone,
    email: a.email,
    novas,
    posicao: [...porCidade].filter((x) => x > porCidade[i]!).length + 1,
    noEstado: porCidade.reduce((x, y) => x + y, 0),
    bairros: [...n].map((qtd, bi) => ({ bi, n: qtd })).filter((b) => b.n > 0).sort((x, y) => y.n - x.n).slice(0, 10),
  };
}
