/**
 * Limite por minuto em memória, por instância do Worker. É aproximado (cada instância conta
 * a sua parte), mas não grava nada: o contador antigo gastava uma escrita de KV por
 * requisição, e a conta inteira só tem 1.000 por dia no plano grátis.
 */
export class LimitePorMinuto {
  private minuto = -1;
  private contagem = new Map<string, number>();

  constructor(private readonly agora: () => number = Date.now) {}

  excedeu(chave: string, teto: number): boolean {
    const minuto = Math.floor(this.agora() / 60_000);
    if (minuto !== this.minuto) {
      this.minuto = minuto;
      this.contagem.clear();
    }
    const n = (this.contagem.get(chave) ?? 0) + 1;
    this.contagem.set(chave, n);
    return n > teto;
  }
}
