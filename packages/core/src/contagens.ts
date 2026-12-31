/** Formato de `dados/contagens.json`, gerado por scripts/gerar_dados_site.py. */
export type Contagens = {
  versao: string;
  competencia: string;
  uf: string;
  /** Divisão CNAE (2 dígitos) → nome. */
  divisoes: Record<string, string>;
  /** Subclasse CNAE (7 dígitos) → nome. */
  atividades: Record<string, string>;
  /** Código do município na Receita → [nome, endereço da página]. */
  cidades: Record<string, [nome: string, slug: string]>;
  /** Municípios sem nenhuma empresa na amostra. */
  sem_dados: string[];
  /** Município → subclasse → [pj, ei, mei, telefone, e-mail]. */
  contagens: Record<string, Record<string, LinhaContagem>>;
};

export type LinhaContagem = [pj: number, ei: number, mei: number, telefone: number, email: number];

export type Total = { pj: number; ei: number; mei: number; telefone: number; email: number };

export function pertenceAoSetor(cnae: string, setor: string | null | undefined): boolean {
  return !setor || cnae.startsWith(setor);
}

/** Soma as empresas de uma cidade (ou de todas) em um setor (divisão ou subclasse, ou todos). */
export function somar(c: Contagens, cidade?: string | null, setor?: string | null): Total {
  const t: Total = { pj: 0, ei: 0, mei: 0, telefone: 0, email: 0 };
  for (const mun of cidade ? [cidade] : Object.keys(c.contagens)) {
    for (const [cnae, linha] of Object.entries(c.contagens[mun] ?? {})) {
      if (!pertenceAoSetor(cnae, setor)) continue;
      t.pj += linha[0];
      t.ei += linha[1];
      t.mei += linha[2];
      t.telefone += linha[3];
      t.email += linha[4];
    }
  }
  return t;
}

export type Posicao = { codigo: string; nome: string; pj: number; ei: number; mei: number };

export function cidadesPorSetor(c: Contagens, setor?: string | null): Posicao[] {
  return Object.keys(c.contagens)
    .map((codigo) => ({ codigo, nome: c.cidades[codigo]![0], ...somar(c, codigo, setor) }))
    .filter((p) => p.pj + p.ei + p.mei > 0)
    .sort((a, b) => b.pj - a.pj || a.nome.localeCompare(b.nome, "pt-BR"));
}

export function setoresPorCidade(c: Contagens, cidade?: string | null): Posicao[] {
  return agrupar(c, cidade, (cnae) => cnae.slice(0, 2), c.divisoes);
}

export function atividadesPorCidade(
  c: Contagens,
  cidade?: string | null,
  setor?: string | null,
): Posicao[] {
  return agrupar(c, cidade, (cnae) => (pertenceAoSetor(cnae, setor) ? cnae : null), c.atividades);
}

function agrupar(
  c: Contagens,
  cidade: string | null | undefined,
  chave: (cnae: string) => string | null,
  nomes: Record<string, string>,
): Posicao[] {
  const grupos = new Map<string, Posicao>();
  for (const mun of cidade ? [cidade] : Object.keys(c.contagens)) {
    for (const [cnae, linha] of Object.entries(c.contagens[mun] ?? {})) {
      const codigo = chave(cnae);
      if (!codigo) continue;
      const g = grupos.get(codigo) ?? { codigo, nome: nomes[codigo]!, pj: 0, ei: 0, mei: 0 };
      g.pj += linha[0];
      g.ei += linha[1];
      g.mei += linha[2];
      grupos.set(codigo, g);
    }
  }
  return [...grupos.values()].sort((a, b) => b.pj - a.pj || a.nome.localeCompare(b.nome, "pt-BR"));
}

export function nomeDoSetor(c: Contagens, setor: string): string | null {
  return (setor.length === 2 ? c.divisoes[setor] : c.atividades[setor]) ?? null;
}

export function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Como as pessoas chamam cada atividade; a classificação oficial usa outros nomes. */
const APELIDOS: Array<[setor: string, nomes: string]> = [
  ["56", "food service, comida, alimentacao, gastronomia, onde comer"],
  ["5611201", "restaurante, restaurantes, pizzaria, pizzarias, churrascaria"],
  ["5611203", "lanchonete, lanchonetes, lanches, hamburgueria, cafeteria, cafe, sorveteria, casa de sucos"],
  ["5611204", "bar, bares, boteco, botecos"],
  ["4721102", "padaria, padarias, panificadora"],
  ["4722901", "acougue, acougues"],
  ["4711302", "supermercado, supermercados"],
  ["4712100", "mercadinho, mercearia, minimercado"],
  ["47", "varejo, loja, lojas, comercio"],
  ["46", "atacado, atacadista, distribuidora, distribuidoras"],
  ["4771701", "farmacia, farmacias, drogaria, drogarias"],
  ["4781400", "loja de roupa, loja de roupas, moda, boutique"],
  ["4744005", "material de construcao, materiais de construcao"],
  ["9602501", "salao de beleza, saloes de beleza, cabeleireiro, cabeleireiros, barbearia, barbearias"],
  ["9313100", "academia, academias"],
  ["4520001", "oficina, oficinas, mecanica, oficina mecanica"],
  ["45", "carros, veiculos, autopecas"],
  ["8630504", "dentista, dentistas, odontologia, clinica odontologica"],
  ["86", "saude, clinica, clinicas, medico, medicos, hospital, laboratorio"],
  ["85", "escola, escolas, curso, cursos, ensino"],
  ["55", "hotel, hoteis, pousada, pousadas"],
  ["69", "advogado, advogados, advocacia, contador, contadores, contabilidade, escritorio contabil"],
  ["68", "imobiliaria, imobiliarias, imoveis"],
  ["49", "transportadora, transportadoras, frete, transporte"],
  ["62", "software, tecnologia, informatica, ti"],
  ["41", "construtora, construtoras, construcao civil"],
  ["43", "eletricista, encanador, reforma, reformas, pintura"],
  ["73", "publicidade, propaganda, marketing, agencia"],
  ["14", "confeccao, confeccoes"],
  ["75", "veterinario, veterinaria, clinica veterinaria"],
  ["80", "seguranca, vigilancia"],
  ["81", "limpeza, faxina, condominio, condominios"],
];

export type OpcaoSetor = { codigo: string; nome: string; apelidos: string };

/** Setores e atividades existentes na base, na ordem: divisão, depois as subclasses dela. */
export function opcoesDeSetor(c: Contagens): OpcaoSetor[] {
  const apelidos = new Map(APELIDOS);
  const nomes = { ...c.divisoes, ...c.atividades };
  return Object.keys(nomes)
    .sort()
    .map((codigo) => ({ codigo, nome: nomes[codigo]!, apelidos: apelidos.get(codigo) ?? "" }));
}

/** Cidade e setor citados em uma pergunta livre; `semDados` é uma cidade fora da amostra. */
export function interpretar(
  c: Contagens,
  pergunta: string,
): { cidade: string | null; setor: string | null; semDados: string | null } {
  const texto = ` ${normalizar(pergunta)} `;

  let cidade: string | null = null;
  let semDados: string | null = null;
  let tamanho = 0;
  const nomes: Array<[string | null, string]> = [
    ...Object.entries(c.cidades).map(([codigo, [nome]]): [string, string] => [codigo, nome]),
    ...c.sem_dados.map((nome): [null, string] => [null, nome]),
  ];
  // Vale o nome mais longo: "São José do Rio Preto" contém outros nomes de cidade.
  for (const [codigo, nome] of nomes) {
    const n = normalizar(nome);
    if (n.length <= tamanho || !texto.includes(` ${n} `)) continue;
    // "estado de São Paulo" fala da base inteira, não da capital.
    if (n === "sao paulo" && /\b(estado|interior) (de|do) sao paulo\b/.test(texto)) continue;
    tamanho = n.length;
    cidade = codigo;
    semDados = codigo ? null : nome;
  }

  let setor: string | null = null;
  tamanho = 0;
  for (const [codigo, lista] of APELIDOS) {
    if (!nomeDoSetor(c, codigo)) continue;
    for (const apelido of lista.split(", ")) {
      if (apelido.length > tamanho && texto.includes(` ${apelido} `)) {
        tamanho = apelido.length;
        setor = codigo;
      }
    }
  }
  if (!setor) {
    for (const { codigo, nome } of opcoesDeSetor(c)) {
      const n = normalizar(nome);
      if (n.length > 4 && n.length > tamanho && texto.includes(` ${n} `)) {
        tamanho = n.length;
        setor = codigo;
      }
    }
  }
  return { cidade, setor, semDados };
}
