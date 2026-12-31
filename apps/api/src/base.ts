import type { Contagens } from "@infotech/core";
import type { Env } from "./ambiente.js";

let contagens: Promise<Contagens> | null = null;

/** Contagens públicas da base, lidas do próprio site e guardadas enquanto a instância viver. */
export function carregarContagens(env: Env): Promise<Contagens> {
  contagens ??= env.ASSETS.fetch("https://geomarket.local/dados/contagens.json")
    .then((r) => {
      if (!r.ok) throw new Error(`contagens.json indisponível (${r.status})`);
      return r.json() as Promise<Contagens>;
    })
    .catch((erro) => {
      contagens = null;
      throw erro;
    });
  return contagens;
}
