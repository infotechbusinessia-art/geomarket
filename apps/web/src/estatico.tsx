import { somar, type Contagens } from "@infotech/core";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { espera } from "./App";
import { Layout } from "./componentes/Layout";
import { contagens, type Bairros, type Mapa } from "./lib/dados";
import { empresas } from "./lib/formato";
import { Cidade } from "./paginas/Cidade";
import { Cidades } from "./paginas/Cidades";
import { Inicio } from "./paginas/Inicio";
import { NaoEncontrada } from "./paginas/NaoEncontrada";
import { Privacidade } from "./paginas/Privacidade";
import { MARCA, ROTAS, tituloDe } from "./rotas";

export type PaginaPronta = {
  arquivo: string;
  titulo: string;
  descricao: string;
  corpo: string;
  indexar: boolean;
  /** Páginas de cidade não carregam JavaScript. */
  script: boolean;
};

/** Com menos empresas que isso, a página de cidade não tem conteúdo que valha indexar. */
const MINIMO_PARA_INDEXAR = 5;

const PRONTAS: Record<string, JSX.Element> = {
  "/": <Inicio />,
  "/cidades": <Cidades />,
  "/privacidade": <Privacidade />,
};

function desenhar(caminho: string, conteudo: JSX.Element, estatica = false): string {
  return renderToStaticMarkup(
    <StaticRouter location={caminho}>
      <Layout estatica={estatica}>{conteudo}</Layout>
    </StaticRouter>,
  );
}

/** Usada só no build, por scripts/gerar-paginas.mjs. */
export function gerarPaginas(c: Contagens, bairros: Bairros, mapa: Mapa): PaginaPronta[] {
  contagens.definir(c);
  const rotas = ROTAS.map((r) => ({
    arquivo: r.caminho === "/" ? "index.html" : `${r.caminho.slice(1)}.html`,
    titulo: tituloDe(r.caminho),
    descricao: r.descricao,
    corpo: desenhar(r.caminho, PRONTAS[r.caminho] ?? espera),
    indexar: !r.privada,
    script: true,
  }));
  const cidades = Object.entries(c.cidades)
    .map(([codigo, [nome, slug]]) => ({ codigo, nome, slug, total: somar(c, codigo) }))
    .filter((x) => x.total.pj > 0)
    .map(({ codigo, nome, slug, total }) => ({
      arquivo: `cidades/${slug}.html`,
      titulo: `Empresas em ${nome} (SP) | ${MARCA}`,
      descricao: `${empresas(total.pj)} em ${nome} na amostra do portal, por setor e bairro. Dados da Receita Federal.`,
      corpo: desenhar(
        `/cidades/${slug}`,
        <Cidade codigo={codigo} contagens={c} bairros={bairros} mapa={mapa} />,
        true,
      ),
      indexar: total.pj >= MINIMO_PARA_INDEXAR,
      script: false,
    }));
  return [
    ...rotas,
    ...cidades,
    {
      arquivo: "404.html",
      titulo: tituloDe("/404"),
      descricao: "Página não encontrada.",
      corpo: desenhar("/404", <NaoEncontrada />, true),
      indexar: false,
      script: false,
    },
  ];
}
