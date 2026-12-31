import { NENHUM, type Estado, type Municipio } from "@infotech/core";

export type Ponto = [lat: number, lon: number];

/** Recorte escolhido no mapa. Vale dentro de uma UF. */
export type Area =
  | { tipo: "tudo" }
  | { tipo: "bairros"; bi: number[] }
  | { tipo: "setores"; si: number[] }
  | { tipo: "raio"; centro: Ponto; km: number }
  | { tipo: "poligono"; pontos: Ponto[] };

export type Caixa = [y0: number, x0: number, y1: number, x1: number];

const RAIO_DA_TERRA_KM = 6371;
const rad = (g: number) => (g * Math.PI) / 180;

export function distanciaKm([a, b]: Ponto, [c, d]: Ponto): number {
  const h = Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2;
  return 2 * RAIO_DA_TERRA_KM * Math.asin(Math.sqrt(h));
}

export function dentroDoPoligono([y, x]: Ponto, pontos: readonly Ponto[]): boolean {
  let dentro = false;
  for (let i = 0, j = pontos.length - 1; i < pontos.length; j = i++) {
    const [yi, xi] = pontos[i]!;
    const [yj, xj] = pontos[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

/** Teste de ponto da área desenhada; null quando a área é por município, bairro ou setor. */
export function testeDePonto(area: Area): ((p: Ponto) => boolean) | null {
  if (area.tipo === "raio") return (p) => distanciaKm(p, area.centro) <= area.km;
  if (area.tipo === "poligono") return (p) => dentroDoPoligono(p, area.pontos);
  return null;
}

export function caixaDaArea(area: Area): Caixa | null {
  if (area.tipo === "raio") {
    const [y, x] = area.centro;
    const dy = area.km / 111.2;
    const dx = dy / Math.max(0.2, Math.cos(rad(y)));
    return [y - dy, x - dx, y + dy, x + dx];
  }
  if (area.tipo === "poligono") {
    const ys = area.pontos.map((p) => p[0]);
    const xs = area.pontos.map((p) => p[1]);
    return [Math.min(...ys), Math.min(...xs), Math.max(...ys), Math.max(...xs)];
  }
  return null;
}

export const cruzam = (a: Caixa, b: Caixa) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Municípios da UF que a área desenhada pode tocar; para as outras áreas, só o escolhido. */
export function municipiosDaArea(e: Estado, cidade: number | null, area: Area): number[] {
  const caixa = caixaDaArea(area);
  if (caixa) return e.cx.flatMap((c, i) => (cruzam(c, caixa) ? [i] : []));
  if (cidade === null) return e.ib.map((_, i) => i);
  const i = e.ib.indexOf(cidade);
  return i < 0 ? [] : [i];
}

export const coordenada = (v: number, min: number, max: number) => min + (v / (NENHUM - 1)) * (max - min);

/** O que da área cai dentro de um município: setores, bairros e a parte da população de cada bairro. */
export type Recorte = {
  setor: Uint8Array;
  bairro: Uint8Array;
  parteDoBairro: Float32Array;
  ponto: ((p: Ponto) => boolean) | null;
  /** O bairro do cadastro manda (escolha por bairro), mesmo que o ponto caia no setor vizinho. */
  porBairro: boolean;
  inteiro: boolean;
};

export function recortar(m: Municipio, caixa: Caixa, area: Area): Recorte {
  const setor = new Uint8Array(m.s.c.length);
  const bairro = new Uint8Array(m.b.n.length);
  const parteDoBairro = new Float32Array(m.b.n.length);
  const ponto = testeDePonto(area);
  if (area.tipo === "tudo") {
    setor.fill(1);
    bairro.fill(1);
    parteDoBairro.fill(1);
    return { setor, bairro, parteDoBairro, ponto, porBairro: false, inteiro: true };
  }
  if (area.tipo === "bairros") area.bi.forEach((b) => b < bairro.length && (bairro[b] = 1));
  if (area.tipo === "setores") area.si.forEach((s) => s < setor.length && (setor[s] = 1));

  const total = new Float64Array(bairro.length);
  const dentro = new Float64Array(bairro.length);
  for (let i = 0; i < setor.length; i++) {
    const b = m.s.b[i]!;
    if (ponto) {
      const y = m.s.y[i]!;
      const x = m.s.x[i]!;
      if (y !== NENHUM && x !== NENHUM && ponto([coordenada(y, caixa[0], caixa[2]), coordenada(x, caixa[1], caixa[3])])) setor[i] = 1;
    } else if (area.tipo === "bairros" && b !== NENHUM) {
      setor[i] = bairro[b]!;
    }
    if (b !== NENHUM) {
      total[b]! += m.s.p[i]!;
      if (setor[i]) dentro[b]! += m.s.p[i]!;
    }
  }
  for (let b = 0; b < bairro.length; b++) {
    if (area.tipo === "bairros") {
      parteDoBairro[b] = bairro[b]!;
      continue;
    }
    const y = m.b.y[b];
    const x = m.b.x[b];
    const centroDentro = ponto ? y != null && x != null && ponto([y, x]) : total[b]! > 0 && dentro[b]! / total[b]! >= 0.5;
    bairro[b] = centroDentro ? 1 : 0;
    parteDoBairro[b] = total[b]! > 0 ? dentro[b]! / total[b]! : bairro[b]!;
  }
  return { setor, bairro, parteDoBairro, ponto, porBairro: area.tipo === "bairros", inteiro: false };
}
