import { categoriaNoTexto } from "@infotech/core";
import { api } from "./api";
import { categorias } from "./pacote";

/** Categoria de um produto descrito em texto livre: primeiro pelas palavras cadastradas, depois pela IA, se houver. */
export async function descobrirCategoria(texto: string): Promise<string | null> {
  const achada = categoriaNoTexto(texto, await categorias());
  if (achada) return achada;
  const r = await api<{ categoria: string | null }>("/v1/ia/categoria", { texto }).catch(() => null);
  return r?.categoria ?? null;
}
