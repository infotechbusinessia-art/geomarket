import { descompactar } from "@infotech/core";
import { api } from "./api";
import { useConta } from "./conta";
import { useRecurso } from "./recurso";

const NADA: ReadonlySet<number> = new Set();

/** Empresas da UF que a conta já comprou nesta versão da base. As de meses anteriores aparecem no orçamento. */
export function useCompradas(uf: string): ReadonlySet<number> {
  const { saldo } = useConta();
  const { dados } = useRecurso(saldo === null ? null : `compradas:${saldo}`, async () => {
    const r = await api<{ itens: Array<{ uf: string; linhas: string }> }>("/v1/compras/linhas");
    const porUf = new Map<string, Set<number>>();
    for (const i of r.itens) {
      const s = porUf.get(i.uf) ?? new Set<number>();
      descompactar(i.linhas).forEach((l) => s.add(l));
      porUf.set(i.uf, s);
    }
    return porUf;
  });
  return dados?.get(uf) ?? NADA;
}
