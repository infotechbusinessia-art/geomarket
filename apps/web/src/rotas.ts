export type Rota = { caminho: string; titulo: string; descricao: string; privada?: boolean };

export const MARCA = "Info Tech BI Geo Market";

/** Páginas do portal. O build gera um arquivo para cada uma, com título e descrição próprios. */
export const ROTAS: Rota[] = [
  {
    caminho: "/",
    titulo: `${MARCA}: quem compra o que você vende, em todo o Brasil`,
    descricao:
      "Diga o que você vende e onde. Veja no mapa as empresas que costumam comprar, o consumo da região e os concorrentes, e baixe a lista em Excel. Versão de teste.",
  },
  {
    caminho: "/buscar",
    titulo: "Buscar empresas",
    descricao: "Busque empresas de qualquer cidade do Brasil por produto, setor, bairro, raio ou área desenhada no mapa.",
  },
  { caminho: "/empresa", titulo: "Empresa", descricao: "Perfil de uma empresa.", privada: true },
  {
    caminho: "/minha-base",
    titulo: "Minha base",
    descricao: "Envie sua planilha de clientes: você só paga por empresa nova e vê no mapa quem já atende.",
  },
  { caminho: "/carrinho", titulo: "Carrinho", descricao: "Empresas escolhidas.", privada: true },
  { caminho: "/creditos", titulo: "Créditos", descricao: "Pacotes de créditos e preço por empresa." },
  { caminho: "/compras", titulo: "Compras", descricao: "Arquivos comprados.", privada: true },
  { caminho: "/listas", titulo: "Listas", descricao: "Buscas salvas e empresas novas do mês.", privada: true },
  { caminho: "/conta", titulo: "Conta", descricao: "Entrar e usar em outro aparelho.", privada: true },
  {
    caminho: "/consultor",
    titulo: "Consultor",
    descricao: "Pergunte quem compra o seu produto em uma cidade e receba a resposta com os números da base.",
  },
  { caminho: "/ajuda", titulo: "Ajuda", descricao: "Perguntas frequentes sobre preços, dados, MEI, contatos e downloads." },
  { caminho: "/termos", titulo: "Termos de uso", descricao: "O que você pode fazer com os dados e o que o serviço garante." },
  {
    caminho: "/privacidade",
    titulo: "Privacidade e remoção",
    descricao: "De onde vêm os dados, o que não vendemos e como tirar sua empresa da base.",
  },
  {
    caminho: "/robo",
    titulo: "Robô do Geo Market: contato e exclusão",
    descricao: "O que o robô do Geo Market coleta, as regras que segue e como pedir para ele não visitar um site.",
  },
  { caminho: "/admin", titulo: "Administração", descricao: "Área restrita.", privada: true },
];

export function tituloDe(caminho: string): string {
  const rota = ROTAS.find((r) => r.caminho === caminho);
  if (!rota) return `Página não encontrada | ${MARCA}`;
  return caminho === "/" ? rota.titulo : `${rota.titulo} | ${MARCA}`;
}
