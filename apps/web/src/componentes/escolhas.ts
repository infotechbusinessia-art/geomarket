import {
  atividadesPorCidade,
  cidadesPorSetor,
  opcoesDeSetor,
  setoresPorCidade,
  somar,
  type Contagens,
} from "@infotech/core";
import type { Opcao } from "./Seletor";

export const TODOS = "todos";
/** Setor em que o portal começa: é a primeira vertical do produto. */
export const SETOR_INICIAL = "56";

export function opcoesSetor(c: Contagens, cidade: string | null): Opcao[] {
  const pj = new Map(
    [...setoresPorCidade(c, cidade), ...atividadesPorCidade(c, cidade)].map((p) => [p.codigo, p.pj]),
  );
  const lista = opcoesDeSetor(c)
    .map((s) => ({
      valor: s.codigo,
      nome: s.nome,
      busca: s.apelidos,
      quantidade: pj.get(s.codigo) ?? 0,
      recuada: s.codigo.length > 2,
    }))
    .filter((o) => o.quantidade > 0 || o.valor === SETOR_INICIAL);
  // Alimentação primeiro; o resto segue a ordem da classificação oficial.
  const inicial = (o: Opcao) => o.valor.startsWith(SETOR_INICIAL);
  return [
    { valor: TODOS, nome: "Todos os setores", quantidade: somar(c, cidade).pj },
    ...lista.filter(inicial),
    ...lista.filter((o) => !inicial(o)),
  ];
}

export function opcoesCidade(c: Contagens, setor: string | null): Opcao[] {
  return [
    { valor: "", nome: "Todo o estado", quantidade: somar(c, null, setor).pj },
    ...cidadesPorSetor(c, setor)
      .filter((p) => p.pj > 0)
      .map((p) => ({ valor: p.codigo, nome: p.nome, quantidade: p.pj })),
  ];
}
