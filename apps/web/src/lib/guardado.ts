import { MAX_EMPRESAS_POR_COMPRA } from "@infotech/core";
import { useSyncExternalStore } from "react";

/** Valor salvo no navegador, igual em todas as telas e abas. */
function guardado<T>(chave: string, inicial: T) {
  let valor: T | undefined;
  const ouvintes = new Set<() => void>();

  const ler = (): T => {
    if (valor === undefined) {
      try {
        valor = JSON.parse(localStorage.getItem(chave) ?? "null") ?? inicial;
      } catch {
        valor = inicial;
      }
    }
    return valor as T;
  };
  const gravar = (novo: T) => {
    valor = novo;
    try {
      localStorage.setItem(chave, JSON.stringify(novo));
    } catch {
      // Navegação privada ou sem espaço: vale só enquanto a página estiver aberta.
    }
    ouvintes.forEach((f) => f());
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key !== chave) return;
      valor = undefined;
      ouvintes.forEach((f) => f());
    });
  }
  const assinar = (f: () => void) => {
    ouvintes.add(f);
    return () => ouvintes.delete(f);
  };
  return { ler, gravar, usar: () => useSyncExternalStore(assinar, ler, () => inicial) };
}

export type ItemCarrinho = { id: number; nome: string; atividade: string; cidade: string; ei: boolean };
type Carrinho = { versao: string; itens: ItemCarrinho[] };

const carrinhoVazio: Carrinho = { versao: "", itens: [] };
const loja = guardado<Carrinho>("geomarket:carrinho", carrinhoVazio);

export const carrinho = {
  usar: () => loja.usar().itens,
  /** Adiciona até o limite por compra e devolve quantas entraram. */
  adicionar(novos: ItemCarrinho[]): number {
    const atual = loja.ler();
    const ids = new Set(atual.itens.map((i) => i.id));
    const entram = novos
      .filter((i) => !ids.has(i.id))
      .slice(0, MAX_EMPRESAS_POR_COMPRA - atual.itens.length);
    loja.gravar({ ...atual, itens: [...atual.itens, ...entram] });
    return entram.length;
  },
  remover(ids: number[]) {
    const atual = loja.ler();
    const fora = new Set(ids);
    loja.gravar({ ...atual, itens: atual.itens.filter((i) => !fora.has(i.id)) });
  },
  limpar() {
    loja.gravar({ ...loja.ler(), itens: [] });
  },
  /** Os números das empresas mudam a cada carga: carrinho de outra versão não vale mais. */
  conferirVersao(versao: string) {
    if (loja.ler().versao !== versao) loja.gravar({ versao, itens: [] });
  },
};

export type MinhaBase = {
  versao: string;
  nome: string;
  lidos: number;
  encontradas: Array<{ id: number; municipio: number; cnae: string; ei: number }>;
};
const base = guardado<MinhaBase | null>("geomarket:minha-base", null);

export const minhaBase = {
  usar: base.usar,
  salvar: base.gravar,
  apagar: () => base.gravar(null),
  conferirVersao(versao: string) {
    const b = base.ler();
    if (b && b.versao !== versao) base.gravar(null);
  },
};
