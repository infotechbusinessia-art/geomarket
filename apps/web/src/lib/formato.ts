const inteiro = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const real = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export const numero = (n: number) => inteiro.format(n);
export const reais = (n: number) => real.format(n);
export const reaisInteiros = (n: number) => `R$ ${inteiro.format(n)}`;

const GRANDEZAS: Array<[number, string]> = [
  [1e9, "bi"],
  [1e6, "mi"],
  [1e3, "mil"],
];
/** 1234567 → "1,2 mi". */
export function curto(n: number): string {
  for (const [peso, nome] of GRANDEZAS) {
    if (n < peso * 0.9995) continue;
    const v = n / peso;
    return `${(v < 10 ? Math.round(v * 10) / 10 : Math.round(v)).toLocaleString("pt-BR")} ${nome}`;
  }
  return inteiro.format(n);
}

export function plural(n: number, um: string, varios: string): string {
  return `${numero(n)} ${n === 1 ? um : varios}`;
}
export const creditos = (n: number) => plural(n, "crédito", "créditos");
export const empresas = (n: number) => plural(n, "empresa", "empresas");

export function dataHora(segundos: number): string {
  return new Date(segundos * 1000).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e", "em"]);

/** A Receita grava tudo em maiúsculas; na tela isso cansa e parece grito. */
export function capitalizar(texto: string): string {
  return texto
    .toLocaleLowerCase("pt-BR")
    .replace(/[\p{L}\d]+/gu, (p, i: number) =>
      (i > 0 && MINUSCULAS.has(p)) || /['’]\p{L}$/u.test(texto.slice(0, i) + p) ? p : p[0]!.toLocaleUpperCase("pt-BR") + p.slice(1),
    );
}

export const PORTES: Record<string, string> = {
  "01": "Microempresa",
  "03": "Pequeno porte",
  "05": "Médio ou grande porte",
};
