import { CREDIT_PACKAGES, CREDITOS_BONUS, LEVEL_CREDITS } from "@infotech/core";
import { numero } from "./formato";

export type Acao = { rotulo: string; href: string };
export type Duvida = { quando: RegExp; pergunta: string; resposta: string; acao: Acao };

/** Perguntas sobre o serviço, mostradas em Ajuda e respondidas pelo consultor. A primeira que casar responde. */
export const DUVIDAS: Duvida[] = [
  {
    quando: /\b(minha (base|lista|planilha)|repetid\w*|duplicad\w*|ja (tenho|sou|atendo)|meus clientes)\b/,
    pergunta: "Como não comprar quem já é meu cliente?",
    resposta:
      "Em Minha base, envie sua planilha (Excel ou CSV) ou cole os CNPJs. A planilha é lida no seu aparelho: só os números de CNPJ vão ao servidor, e nada fica guardado lá. Depois disso, a busca deixa seus clientes de fora e o mapa marca onde eles estão.",
    acao: { rotulo: "Conferir minha base", href: "/minha-base" },
  },
  {
    quando: /\b(lgpd|privacidade|opt out|sair da base|(remover|excluir|tirar|apagar) (minha|meu|a minha|o meu))\b/,
    pergunta: "Como tiro minha empresa da base?",
    resposta:
      "Informe o CNPJ na página de privacidade. Na hora, o nome some do portal e a empresa deixa de ser vendida. Na carga do mês seguinte ela sai também das contagens.",
    acao: { rotulo: "Privacidade e remoção", href: "/privacidade#remover" },
  },
  {
    quando: /\b(mei|meis|microempreendedor\w*)\b/,
    pergunta: "Vocês vendem dados de MEI?",
    resposta: "Não. O MEI entra só em contagem, para mostrar o tamanho da concorrência. Ele nunca aparece em lista, no mapa nem no arquivo.",
    acao: { rotulo: "Abrir a busca", href: "/buscar" },
  },
  {
    quando: /\b(empresarios? individua(l|is)|ei)\b/,
    pergunta: "E o empresário individual?",
    resposta:
      "Fica fora da busca, a menos que você ligue essa opção no filtro. Como é uma pessoa física, vai sem nome, sem telefone, sem e-mail, sem rua e com o CNPJ parcial: só bairro, cidade e atividade.",
    acao: { rotulo: "Abrir a busca", href: "/buscar" },
  },
  {
    quando: /\b(pix|pagamento|pagar|boleto|cartao)\b/,
    pergunta: "Vou pagar alguma coisa agora?",
    resposta: "Não. Esta é uma versão de teste e o Pix é simulado: você escolhe um pacote, toca em simular o pagamento e os créditos entram na hora.",
    acao: { rotulo: "Ver créditos", href: "/creditos" },
  },
  {
    quando: /\b(preco|precos|custa|custam|valor|valores|credito|creditos|pacote|pacotes|plano|planos|essencial|vertical)\b/,
    pergunta: "Quanto custa?",
    resposta: `Pesquisar, ver o mapa e as contagens é grátis. Cada empresa custa ${LEVEL_CREDITS.essencial} crédito no nível Essencial, ${LEVEL_CREDITS.completo} no Completo e ${LEVEL_CREDITS.vertical} no Vertical, e você só paga o nível maior por quem tem os dados dele. Você começa com ${CREDITOS_BONUS} créditos. Os pacotes são: ${Object.values(
      CREDIT_PACKAGES,
    )
      .map((p) => `${numero(p.credits)} créditos por R$ ${numero(p.priceReais)}`)
      .join("; ")}.`,
    acao: { rotulo: "Ver créditos", href: "/creditos" },
  },
  {
    quando: /\b(baixar|baixo|download|excel|csv|planilha|arquivo|exportar)\b/,
    pergunta: "Como recebo as empresas que comprei?",
    resposta: "Em Excel ou CSV, na hora. Tudo o que você comprou fica em Compras e pode ser baixado de novo quando quiser.",
    acao: { rotulo: "Ver compras", href: "/compras" },
  },
  {
    quando: /\b(telefones?|emails?|e mails?|contatos?|whatsapp)\b/,
    pergunta: "Os telefones e e-mails funcionam?",
    resposta:
      "São os que a empresa informou à Receita Federal, quando informou. Ninguém ligou para conferir: alguns podem estar antigos. Quando o mesmo contato aparece em dez empresas ou mais, ou o e-mail parece ser de contabilidade, o arquivo avisa que pode ser do contador.",
    acao: { rotulo: "Buscar com telefone ou e-mail", href: "/buscar?uf=SP&cidade=3550308&setor=5611201&contato=algum" },
  },
  {
    quando: /\b(consumo|estimativa|participacao|share|fatia|calcul\w*|pof|ibge|censo)\b/,
    pergunta: "Como o consumo e a participação são calculados?",
    resposta:
      "O consumo soma as famílias da área por faixa de renda (Censo 2022, IBGE) e multiplica pelo gasto médio de cada faixa no estado (POF 2024-2025, IBGE), com preços corrigidos pelo IPCA. Como é estimativa, vem em faixa. A participação divide o mercado por igual entre os concorrentes e a sua empresa: é um ponto de partida, não uma previsão.",
    acao: { rotulo: "Ver um exemplo", href: "/buscar?uf=SP&cidade=3509502&vendo=queijos&ver=mercado" },
  },
  {
    quando: /\b(fonte|origem|de onde|receita federal|atualizad\w*|atualiza\w*|complet[ao]|confiave\w*|dados)\b/,
    pergunta: "De onde vêm os dados?",
    resposta:
      "Do cadastro público de CNPJ da Receita Federal, com todas as empresas ativas do Brasil. Os números de moradores, renda e consumo são do IBGE. A Receita publica uma versão nova por mês.",
    acao: { rotulo: "Privacidade e fontes", href: "/privacidade" },
  },
  {
    quando: /\b(outro aparelho|outro computador|outro celular|entrar|login|senha|minha conta)\b/,
    pergunta: "Como uso minha conta em outro aparelho?",
    resposta: "Em Conta. Lá você entra com seu e-mail ou, enquanto o acesso por e-mail não estiver ligado, gera um código pessoal e digita no outro aparelho.",
    acao: { rotulo: "Abrir minha conta", href: "/conta" },
  },
];
