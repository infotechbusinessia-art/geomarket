export interface FilaItem {
  leadId: number;
  cnpj: string;
  uf: string;
  cnae: string;
  pessoa_natural: boolean;
  prioridade: number;
}

/**
 * Fila Completo: food service PJ em SP primeiro.
 * Prioridade maior = processa antes. Ciclo sugerido: 30 dias.
 */
export function prioridadeReputacao(item: {
  uf: string;
  cnae: string;
  pessoa_natural: boolean;
}): number {
  let p = 0;
  if (item.uf.toUpperCase() === "SP") p += 100;
  if (String(item.cnae).startsWith("56")) p += 50;
  if (!item.pessoa_natural) p += 20; // PJ antes de EI
  return p;
}

export function ordenarFila(itens: FilaItem[]): FilaItem[] {
  return [...itens]
    .map((i) => ({
      ...i,
      prioridade: prioridadeReputacao(i),
    }))
    .sort((a, b) => b.prioridade - a.prioridade || a.leadId - b.leadId);
}
