import { gerarCsv, gerarXlsx, slug, type Celula } from "@infotech/core";
import { api, ErroApi, type Compra } from "./api";

export type Entrega = { compra: Compra; colunas: string[]; empresas: Celula[][] };
type Parte = Entrega & { partes: number };

const JUNTAS = 4;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pedirParte(id: string, n: number): Promise<Parte> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      return await api<Parte>(`/v1/compras/${encodeURIComponent(id)}/parte?n=${n}`);
    } catch (e) {
      // Compra espalhada pelo estado tem muitas partes: ao bater o limite por minuto, espera e continua.
      if (tentativa === 6 || !(e instanceof ErroApi) || (e.status !== 429 && e.status !== 0)) throw e;
      await pausa(4000 * (tentativa + 1));
    }
  }
}

export const primeiraParte = (id: string) => pedirParte(id, 0);

/** Junta as partes da compra. O servidor manda poucas empresas por vez para caber no plano grátis. */
export async function entregar(id: string, aoAndar: (feito: number) => void): Promise<Entrega> {
  const primeira = await pedirParte(id, 0);
  const partes: Celula[][][] = [primeira.empresas];
  let proxima = 1;
  let prontas = 1;
  const trabalhar = async () => {
    while (proxima < primeira.partes) {
      const n = proxima++;
      partes[n] = (await pedirParte(id, n)).empresas;
      aoAndar(++prontas / primeira.partes);
    }
  };
  await Promise.all(Array.from({ length: JUNTAS }, trabalhar));
  return { compra: primeira.compra, colunas: primeira.colunas, empresas: partes.flat() };
}

export function salvar({ compra, colunas, empresas }: Entrega, formato: "xlsx" | "csv") {
  const corpo =
    formato === "csv"
      ? new Blob([gerarCsv(colunas, empresas)], { type: "text/csv;charset=utf-8" })
      : new Blob([gerarXlsx("Empresas", colunas, empresas) as Uint8Array<ArrayBuffer>], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(corpo);
  a.download = `geomarket-${slug(compra.descricao).slice(0, 50) || "empresas"}-${new Date(compra.criada_em * 1000).toISOString().slice(0, 10)}.${formato}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
