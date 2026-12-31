/** Subconjunto do D1 que a API usa. Os testes implementam o mesmo contrato com SQLite real. */
export type Resultado<T> = {
  results: T[];
  meta?: { rows_read?: number; rows_written?: number };
};

export interface Consulta {
  bind(...params: unknown[]): Consulta;
  all<T = Record<string, unknown>>(): Promise<Resultado<T>>;
}

export interface Banco {
  prepare(sql: string): Consulta;
  /** Transação: ou todas as instruções valem, ou nenhuma. */
  batch<T = Record<string, unknown>>(consultas: Consulta[]): Promise<Array<Resultado<T>>>;
}
