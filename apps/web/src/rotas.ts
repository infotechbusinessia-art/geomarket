export type Rota = { caminho: string; titulo: string; descricao: string; privada?: boolean };

export const MARCA = "Info Tech BI Geo Market";

/** Páginas do portal. O build gera um arquivo para cada uma, com título e descrição próprios. */
export const ROTAS: Rota[] = [
  {
    caminho: "/",
    titulo: `${MARCA}: empresas de São Paulo por setor e cidade`,
    descricao:
      "Escolha um setor e uma cidade, veja no mapa quantas empresas existem e baixe a lista em Excel. Versão de teste com dados da Receita Federal.",
  },
  {
    caminho: "/buscar",
    titulo: "Buscar empresas",
    descricao: "Busque empresas de São Paulo por setor, cidade e bairro, em lista ou no mapa.",
  },
  {
    caminho: "/minha-base",
    titulo: "Minha base",
    descricao: "Envie sua planilha de clientes e não compre empresas que você já conhece.",
  },
  { caminho: "/carrinho", titulo: "Carrinho", descricao: "Empresas escolhidas.", privada: true },
  { caminho: "/creditos", titulo: "Créditos", descricao: "Pacotes de créditos e preços." },
  { caminho: "/compras", titulo: "Compras", descricao: "Arquivos comprados.", privada: true },
  {
    caminho: "/consultor",
    titulo: "Consultor",
    descricao: "Pergunte sobre setores e cidades e receba respostas com os números da base.",
  },
  {
    caminho: "/privacidade",
    titulo: "Privacidade e remoção",
    descricao: "De onde vêm os dados, o que não vendemos e como tirar sua empresa da base.",
  },
  {
    caminho: "/cidades",
    titulo: "Empresas por cidade em São Paulo",
    descricao: "Veja quantas empresas há na base em cada cidade do estado de São Paulo.",
  },
  { caminho: "/admin", titulo: "Administração", descricao: "Área restrita.", privada: true },
];

export function tituloDe(caminho: string): string {
  const rota = ROTAS.find((r) => r.caminho === caminho);
  if (!rota) return `Página não encontrada | ${MARCA}`;
  return caminho === "/" ? rota.titulo : `${rota.titulo} | ${MARCA}`;
}
