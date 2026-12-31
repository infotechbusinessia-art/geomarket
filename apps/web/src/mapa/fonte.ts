import { PMTiles, type RangeResponse, type Source } from "pmtiles";
import { brasil, trecho } from "../lib/pacote";

/** PMTiles do Brasil cortado em blocos de tamanho fixo: funciona em qualquer hospedagem, mesmo sem leitura por faixa. */
class FonteEmBlocos implements Source {
  constructor(private readonly prefixo: string) {}
  getKey = () => this.prefixo;
  async getBytes(inicio: number, tamanho: number): Promise<RangeResponse> {
    const { bloco } = await brasil();
    const b = await trecho(this.prefixo, inicio, tamanho, bloco);
    return { data: b.slice().buffer as ArrayBuffer };
  }
}

export const azulejos = (prefixo: "areas" | "pontos") => new PMTiles(new FonteEmBlocos(prefixo));
