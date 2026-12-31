export type Uf = { nome: string; codigo: number; lat: number; lon: number };

/** Código do IBGE e um ponto perto do centro da população, para o mapa do Brasil. */
export const UFS: Record<string, Uf> = {
  AC: { nome: "Acre", codigo: 12, lat: -9.6, lon: -68.9 },
  AL: { nome: "Alagoas", codigo: 27, lat: -9.6, lon: -36.4 },
  AM: { nome: "Amazonas", codigo: 13, lat: -4.0, lon: -63.0 },
  AP: { nome: "Amapá", codigo: 16, lat: 1.2, lon: -51.8 },
  BA: { nome: "Bahia", codigo: 29, lat: -12.6, lon: -41.0 },
  CE: { nome: "Ceará", codigo: 23, lat: -5.1, lon: -39.5 },
  DF: { nome: "Distrito Federal", codigo: 53, lat: -15.8, lon: -47.9 },
  ES: { nome: "Espírito Santo", codigo: 32, lat: -19.7, lon: -40.5 },
  GO: { nome: "Goiás", codigo: 52, lat: -16.3, lon: -50.3 },
  MA: { nome: "Maranhão", codigo: 21, lat: -4.8, lon: -45.2 },
  MG: { nome: "Minas Gerais", codigo: 31, lat: -18.9, lon: -44.6 },
  MS: { nome: "Mato Grosso do Sul", codigo: 50, lat: -20.7, lon: -54.6 },
  MT: { nome: "Mato Grosso", codigo: 51, lat: -13.2, lon: -56.0 },
  PA: { nome: "Pará", codigo: 15, lat: -3.9, lon: -52.0 },
  PB: { nome: "Paraíba", codigo: 25, lat: -7.1, lon: -36.6 },
  PE: { nome: "Pernambuco", codigo: 26, lat: -8.4, lon: -37.8 },
  PI: { nome: "Piauí", codigo: 22, lat: -7.4, lon: -42.7 },
  PR: { nome: "Paraná", codigo: 41, lat: -24.6, lon: -51.6 },
  RJ: { nome: "Rio de Janeiro", codigo: 33, lat: -22.3, lon: -42.7 },
  RN: { nome: "Rio Grande do Norte", codigo: 24, lat: -5.8, lon: -36.6 },
  RO: { nome: "Rondônia", codigo: 11, lat: -10.9, lon: -62.8 },
  RR: { nome: "Roraima", codigo: 14, lat: 2.1, lon: -61.4 },
  RS: { nome: "Rio Grande do Sul", codigo: 43, lat: -29.7, lon: -53.3 },
  SC: { nome: "Santa Catarina", codigo: 42, lat: -27.2, lon: -50.3 },
  SE: { nome: "Sergipe", codigo: 28, lat: -10.6, lon: -37.4 },
  SP: { nome: "São Paulo", codigo: 35, lat: -22.3, lon: -48.6 },
  TO: { nome: "Tocantins", codigo: 17, lat: -10.2, lon: -48.3 },
};

const PELO_CODIGO = new Map(Object.entries(UFS).map(([uf, { codigo }]) => [codigo, uf]));

/** UF de um município (7 dígitos do IBGE), setor ou do próprio código da UF. */
export const ufDoCodigo = (codigo: number | string): string => PELO_CODIGO.get(Number(String(codigo).slice(0, 2)))!;
