import type { Categoria, Cidades, Cnae, SubtipoPublico } from "./pacote.js";
import { UFS } from "./ufs.js";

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

/** Divisões e subclasses da base, na ordem da classificação: cada divisão e depois as subclasses dela. */
export function opcoesDeSetor(c: Cnae): OpcaoSetor[] {
  const apelidos = new Map(APELIDOS);
  const nomes = new Map([...Object.entries(c.divisoes), ...c.subs]);
  return [...nomes]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([codigo, nome]) => ({ codigo, nome, apelidos: apelidos.get(codigo) ?? "" }));
}

export function nomeDoSetor(c: Cnae, codigo: string): string | null {
  return (codigo.length === 2 ? c.divisoes[codigo] : c.subs.find(([x]) => x === codigo)?.[1]) ?? null;
}

export type Interpretacao = { uf: string | null; cidade: number | null; setor: string | null; categoria: string | null };

/** "restaurantes em Campinas" → lugar, setor e categoria de produto citados em uma frase livre. */
export function interpretar(pergunta: string, cidades: Cidades, cnae: Cnae, categorias: readonly Categoria[]): Interpretacao {
  const texto = ` ${normalizar(pergunta)} `;
  const { uf: ufCitada, sigla } = ufNoTexto(pergunta, texto);
  const achada = cidadeNoTexto(texto, cidades, ufCitada, sigla);
  return {
    uf: achada?.uf ?? ufCitada,
    cidade: achada?.ib ?? null,
    setor: setorNoTexto(texto, cnae),
    categoria: categoriaNoTexto(texto, categorias),
  };
}

function ufNoTexto(original: string, texto: string): { uf: string | null; sigla: boolean } {
  // Siglas só em maiúsculas: "pa", "to" e "se" minúsculos são outras palavras.
  const sigla = Object.keys(UFS).find((uf) => new RegExp(`(^|[^\\p{L}])${uf}([^\\p{L}]|$)`, "u").test(original));
  if (sigla) return { uf: sigla, sigla: true };
  let melhor: string | null = null;
  for (const [uf, { nome }] of Object.entries(UFS)) {
    const n = normalizar(nome);
    // "Mato Grosso do Sul" contém "Mato Grosso": vale o nome mais longo.
    if (texto.includes(` ${n} `) && n.length > (melhor ? UFS[melhor]!.nome.length : 0)) melhor = uf;
  }
  return { uf: melhor, sigla: false };
}

const ANTES_DE_LUGAR = "(em|no|na|de|do|da|para|pra|por|cidade|municipio)";

function cidadeNoTexto(texto: string, c: Cidades, ufCitada: string | null, sigla: boolean) {
  let melhor: { uf: string; ib: number; tamanho: number; v: number } | null = null;
  const estado = /\b(estado|interior|todo o estado) (de|do|da)\b/.test(texto);
  let i = 0;
  for (const [uf, n] of c.uf) {
    const nomeUf = normalizar(UFS[uf]!.nome);
    for (const fim = i + n; i < fim; i++) {
      const nome = normalizar(c.nome[i]!);
      if (!texto.includes(` ${nome} `)) continue;
      // "estado de São Paulo" fala do estado, não da capital.
      if (nome === nomeUf && estado) continue;
      // Muita cidade tem nome de palavra comum: sozinha, ela precisa vir como lugar.
      if (!nome.includes(" ") && !new RegExp(` ${ANTES_DE_LUGAR} ${nome} |^ ${nome} $`).test(texto) && !(sigla && uf === ufCitada)) continue;
      const daUf = sigla && ufCitada && uf !== ufCitada;
      if (daUf) continue;
      const v = c.v[i]!;
      if (!melhor || nome.length > melhor.tamanho || (nome.length === melhor.tamanho && v > melhor.v)) {
        melhor = { uf, ib: c.ib[i]!, tamanho: nome.length, v };
      }
    }
  }
  return melhor;
}

function setorNoTexto(texto: string, cnae: Cnae): string | null {
  let setor: string | null = null;
  let tamanho = 0;
  const conferir = (codigo: string, nome: string) => {
    if (nome.length <= tamanho || !texto.includes(` ${nome} `)) return;
    tamanho = nome.length;
    setor = codigo;
  };
  for (const [codigo, lista] of APELIDOS) for (const apelido of lista.split(", ")) conferir(codigo, apelido);
  if (setor) return setor;
  for (const { codigo, nome } of opcoesDeSetor(cnae)) {
    const n = normalizar(nome);
    if (n.length > 4) conferir(codigo, n);
  }
  return setor;
}

/** Categoria do produto pelas palavras cadastradas, aceitando plural simples. */
export function categoriaNoTexto(textoLivre: string, categorias: readonly Categoria[]): string | null {
  const texto = ` ${normalizar(textoLivre)} `;
  let melhor: string | null = null;
  let tamanho = 0;
  for (const c of categorias) {
    for (const palavra of [c.nome, ...c.palavras]) {
      const p = normalizar(palavra);
      if (p.length <= tamanho) continue;
      if (new RegExp(` ${p}(s|es)? `).test(texto)) {
        melhor = c.id;
        tamanho = p.length;
      }
    }
  }
  return melhor;
}

/** "pizzarias", "bares" e "padaria" → a palavra sem plural, só para comparar. */
const singular = (p: string) => p.replace(/oes$/, "ao").replace(/([rz])es$/, "$1").replace(/ns$/, "m").replace(/([^s])s$/, "$1");
const emSingular = (t: string) => ` ${normalizar(t).split(" ").map(singular).join(" ")} `;

/**
 * Tipos de negócio citados pelo nome numa frase ("pizzarias em Campinas"). O site não recebe as regras do
 * classificador: compara o nome inteiro e, em nome composto ("Padaria e confeitaria"), cada parte.
 */
export function subtiposNoTexto(textoLivre: string, lista: readonly SubtipoPublico[]): SubtipoPublico[] {
  const texto = emSingular(textoLivre);
  const achados = lista.flatMap((s) => {
    const partes = [s.nome, ...s.nome.split(/ e |, /)].map(emSingular).filter((p) => p.length > 4 && texto.includes(p));
    return partes.length ? [{ s, tamanho: Math.max(...partes.map((p) => p.length)) }] : [];
  });
  // "Farmácia de manipulação" cita também "farmácia": vale o nome mais longo.
  const maior = Math.max(0, ...achados.map((a) => a.tamanho));
  return achados.filter((a) => a.tamanho === maior).map((a) => a.s);
}
