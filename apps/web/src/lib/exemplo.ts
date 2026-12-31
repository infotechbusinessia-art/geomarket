import { analisar, buscar } from "./busca";
import { escreverConsulta, lerConsulta } from "./consulta";
import { descreverMercado, type Dado } from "./mercado";
import { brasil, categorias, cidades, exemploPronto } from "./pacote";
import { useRecurso } from "./recurso";

export type Exemplo = {
  versao: string;
  total: number;
  mei: number;
  produto: string;
  lugar: string;
  busca: string;
  compradores: number;
  telefone: number;
  email: number;
  mercado: Dado[];
};

const BUSCA = "uf=SP&cidade=3509502&vendo=queijos";

/** Um caso real, com os números da base no ar. Calculado no build e gravado junto com os dados. */
export async function calcularExemplo(): Promise<Exemplo> {
  const c = lerConsulta(new URLSearchParams(BUSCA));
  const [br, ks, cs, achados, mercado] = await Promise.all([brasil(), categorias(), cidades(), buscar(c), analisar(c)]);
  const ufs = Object.values(br.ufs);
  return {
    versao: br.versao,
    total: ufs.reduce((s, u) => s + u.v, 0),
    mei: ufs.reduce((s, u) => s + u.mei, 0),
    produto: ks.find((k) => k.id === c.vendo)!.nome.toLowerCase(),
    lugar: cs.nome[cs.ib.indexOf(c.cidade!)]!,
    busca: `/buscar?${escreverConsulta(c)}`,
    compradores: achados.total,
    telefone: achados.telefone,
    email: achados.email,
    mercado: descreverMercado(mercado),
  };
}

let pronto: Exemplo | null = null;
export const definirExemplo = (e: Exemplo) => (pronto = e);

export function useExemplo(): Exemplo | null {
  const { dados } = useRecurso(pronto ? null : "exemplo", async () => {
    pronto = await exemploPronto<Exemplo>().catch(calcularExemplo);
    return pronto;
  });
  return pronto ?? dados;
}
