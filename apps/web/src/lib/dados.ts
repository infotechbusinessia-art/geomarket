import type { Contagens } from "@infotech/core";
import { useEffect, useState } from "react";

export type Mapa = {
  largura: number;
  altura: number;
  municipios: Array<[codigo: number, nome: string, x: number, y: number, contorno: string]>;
};
/** cidade → bairro → divisão CNAE → [pj, ei] */
export type Bairros = Record<string, Record<string, Record<string, [number, number]>>>;

/** Arquivo público baixado uma vez por visita e compartilhado entre as telas. */
function recurso<T>(url: string) {
  let valor: T | null = null;
  let pedido: Promise<T> | null = null;

  const carregar = () =>
    (pedido ??= fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`${url}: ${r.status}`);
        return r.json() as Promise<T>;
      })
      .then((v) => (valor = v))
      .catch((erro) => {
        pedido = null;
        throw erro;
      }));

  function usar(quando = true): { dados: T | null; erro: boolean; tentarDeNovo: () => void } {
    const [dados, setDados] = useState(valor);
    const [erro, setErro] = useState(false);
    const [tentativa, setTentativa] = useState(0);
    useEffect(() => {
      if (dados || !quando) return;
      let ativo = true;
      setErro(false);
      carregar().then(
        (v) => ativo && setDados(v),
        () => ativo && setErro(true),
      );
      return () => {
        ativo = false;
      };
    }, [dados, quando, tentativa]);
    return { dados, erro, tentarDeNovo: () => setTentativa((t) => t + 1) };
  }

  return { carregar, usar, definir: (v: T) => (valor = v) };
}

export const contagens = recurso<Contagens>("/dados/contagens.json");
export const mapaSp = recurso<Mapa>("/dados/mapa-sp.json");
export const bairros = recurso<Bairros>("/dados/bairros.json");
