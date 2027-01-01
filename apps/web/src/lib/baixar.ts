import { gerarCsv, gerarXlsx, slug, type Celula } from "@infotech/core";
import { api, ErroApi, type Compra } from "./api";

/** `etiquetas` segue a ordem de `empresas`: é por ela que se marca a situação de cada uma. */
export type Entrega = { compra: Compra; colunas: string[]; empresas: Celula[][]; etiquetas: number[] };
type Parte = Entrega & { partes: number };

const JUNTAS = 4;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Partes já baixadas nesta visita. Fica só na memória: dado pago não é gravado no aparelho. */
const guardadas = new Map<string, Promise<Parte>>();
const MAX_GUARDADAS = 200;

export function pedirParte(id: string, n: number): Promise<Parte> {
  const chave = `${id}:${n}`;
  let p = guardadas.get(chave);
  if (!p) {
    p = baixarParte(id, n);
    p.catch(() => guardadas.delete(chave));
    guardadas.set(chave, p);
    if (guardadas.size > MAX_GUARDADAS) guardadas.delete(guardadas.keys().next().value!);
  }
  return p;
}

async function baixarParte(id: string, n: number): Promise<Parte> {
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

/** Junta as partes da compra. O servidor manda poucas empresas por vez para caber no plano grátis. */
export async function entregar(id: string, aoAndar: (feito: number) => void): Promise<Entrega> {
  const primeira = await pedirParte(id, 0);
  const partes: Parte[] = [primeira];
  let proxima = 1;
  let prontas = 1;
  const trabalhar = async () => {
    while (proxima < primeira.partes) {
      const n = proxima++;
      partes[n] = await pedirParte(id, n);
      aoAndar(++prontas / primeira.partes);
    }
  };
  await Promise.all(Array.from({ length: JUNTAS }, trabalhar));
  return { compra: primeira.compra, colunas: primeira.colunas, empresas: partes.flatMap((p) => p.empresas), etiquetas: partes.flatMap((p) => p.etiquetas) };
}

export const SITUACAO = "Situação";

/** Só as colunas e as empresas pedidas, na ordem do arquivo completo. */
export function recortarEntrega(e: Entrega, colunas: ReadonlySet<string>, situacao: (etiqueta: number) => string, vale: (etiqueta: number) => boolean): Entrega {
  const quais = e.colunas.flatMap((c, i) => (colunas.has(c) ? [i] : []));
  const linhas = e.etiquetas.flatMap((t, i) => (vale(t) ? [i] : []));
  const comSituacao = colunas.has(SITUACAO);
  return {
    compra: e.compra,
    colunas: [...(comSituacao ? [SITUACAO] : []), ...quais.map((i) => e.colunas[i]!)],
    empresas: linhas.map((l) => [...(comSituacao ? [situacao(e.etiquetas[l]!)] : []), ...quais.map((i) => e.empresas[l]![i]!)]),
    etiquetas: linhas.map((l) => e.etiquetas[l]!),
  };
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
