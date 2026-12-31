import type { Banco, Consulta, Resultado } from "./types.js";

/** Consulta com o atalho `first`, que no D1 puro não devolve a contagem de linhas. */
export class ConsultaMedida implements Consulta {
  constructor(
    private readonly dono: BancoMedido,
    readonly crua: Consulta,
  ) {}

  bind(...params: unknown[]): ConsultaMedida {
    return new ConsultaMedida(this.dono, this.crua.bind(...params));
  }

  async all<T = Record<string, unknown>>(): Promise<Resultado<T>> {
    return this.dono.somar(await this.crua.all<T>());
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (await this.all<T>()).results[0] ?? null;
  }
}

/** Soma as linhas lidas e gravadas que o próprio D1 informa em cada resposta. */
export class BancoMedido implements Banco {
  lidas = 0;
  gravadas = 0;

  constructor(readonly cru: Banco) {}

  prepare(sql: string): ConsultaMedida {
    return new ConsultaMedida(this, this.cru.prepare(sql));
  }

  async batch<T = Record<string, unknown>>(consultas: Consulta[]): Promise<Array<Resultado<T>>> {
    const cruas = consultas.map((c) => (c instanceof ConsultaMedida ? c.crua : c));
    const respostas = await this.cru.batch<T>(cruas);
    respostas.forEach((r) => this.somar(r));
    return respostas;
  }

  somar<T>(r: Resultado<T>): Resultado<T> {
    this.lidas += r.meta?.rows_read ?? 0;
    this.gravadas += r.meta?.rows_written ?? 0;
    return r;
  }
}
