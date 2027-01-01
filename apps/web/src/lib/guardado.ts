import { compactar, descompactar, LEVEL_CREDITS, MAX_EMPRESAS_POR_COMPRA, type Nivel } from "@infotech/core";
import { useSyncExternalStore } from "react";
import { linhasDoLote, type Lote } from "./lote";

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

type Carrinho = { versao: string; lotes: Lote[] };
const carrinhoVazio: Carrinho = { versao: "", lotes: [] };
const loja = guardado<Carrinho>("geomarket:carrinho:2", carrinhoVazio);

export const quantasNoCarrinho = (lotes: readonly Lote[]) => lotes.reduce((s, l) => s + l.qtd, 0);

export const carrinho = {
  usar: () => loja.usar().lotes,
  /** Falso quando passaria do limite por compra. */
  adicionar(lote: Lote): boolean {
    const atual = loja.ler();
    if (quantasNoCarrinho(atual.lotes) + lote.qtd > MAX_EMPRESAS_POR_COMPRA) return false;
    loja.gravar({ ...atual, lotes: [...atual.lotes, lote] });
    return true;
  },
  remover(id: string) {
    const atual = loja.ler();
    loja.gravar({ ...atual, lotes: atual.lotes.filter((l) => l.id !== id) });
  },
  /** O preço exato sai do servidor; aqui fica o teto do nível. */
  mudarNivel(id: string, nivel: Nivel) {
    const atual = loja.ler();
    loja.gravar({ ...atual, lotes: atual.lotes.map((l) => (l.id === id ? { ...l, nivel, creditos: l.qtd * LEVEL_CREDITS[nivel] } : l)) });
  },
  limpar() {
    loja.gravar({ ...loja.ler(), lotes: [] });
  },
  /** O número de cada empresa muda a cada carga: carrinho de outra versão não vale mais. */
  conferirVersao(versao: string): boolean {
    const atual = loja.ler();
    if (atual.versao === versao) return true;
    loja.gravar({ versao, lotes: [] });
    return !atual.lotes.length;
  },
};

/** Linhas já escolhidas de uma UF, para não pôr a mesma empresa duas vezes. */
export function linhasNoCarrinho(lotes: readonly Lote[], uf: string): Set<number> {
  return new Set(lotes.filter((l) => l.uf === uf).flatMap(linhasDoLote));
}

/** Clientes de quem usa o portal: só etiquetas dos CNPJs e as linhas achadas em cada UF já comparada. */
export type MinhaBase = {
  versao: string;
  nome: string;
  validos: number;
  etiquetas: string;
  ufs: Record<string, { n: number; linhas: string }>;
};
const base = guardado<MinhaBase | null>("geomarket:minha-base:2", null);

export const minhaBase = {
  usar: base.usar,
  salvar: base.gravar,
  apagar: () => base.gravar(null),
  guardarUf(uf: string, linhas: readonly number[]) {
    const b = base.ler();
    if (b) base.gravar({ ...b, ufs: { ...b.ufs, [uf]: { n: linhas.length, linhas: compactar(linhas) } } });
  },
  /** As etiquetas continuam valendo na carga nova; as linhas, não. */
  conferirVersao(versao: string) {
    const b = base.ler();
    if (b && b.versao !== versao) base.gravar({ ...b, versao, ufs: {} });
  },
};

export function linhasDaMinhaBase(b: MinhaBase | null, uf: string): Set<number> | null {
  const daUf = b?.ufs[uf];
  return daUf ? new Set(descompactar(daUf.linhas)) : null;
}

/** Barra lateral do computador: o que a pessoa escolheu, ou nulo para decidir pela largura da tela. */
const barra = guardado<"aberta" | "recolhida" | null>("geomarket:lateral", null);
export const lateral = { usar: barra.usar, salvar: barra.gravar };
