import { criarClassificador, type DicionarioSubtipos } from "@infotech/core";
import dicionario from "../../../data/ref/subtipos.json";

/** O mesmo dicionário do pipeline. Fica só no servidor: o site recebe apenas nomes, grupos e atividades. */
export const classificador = criarClassificador(dicionario as unknown as DicionarioSubtipos);

/** "subtipos-1" → 1. O D1 guarda só o número. */
export const versaoDoDicionario = Number(classificador.versao.replace(/\D/g, "")) || 0;

const nomeDoGrupo = new Map(classificador.grupos.map((g) => [g.chave, g.nome]));

export function subtipoPublico(id: number): { id: number; chave: string; nome: string; grupo: string } | null {
  const s = classificador.porId(id);
  return s && { id, chave: s.chave, nome: s.nome, grupo: nomeDoGrupo.get(s.grupo) ?? s.grupo };
}
