import { A, NENHUM, type Municipio, type Segmento } from "@infotech/core";
import { coordenada, type Caixa } from "./area";

const R_TERRA = 6_371_000;
const RAD = Math.PI / 180;

/** Distância Haversine em metros entre duas coordenadas (lat, lon). */
export function distanciaMetros(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_TERRA * Math.asin(Math.sqrt(Math.min(1, a)));
}

export const ROTULO_PRECISAO: Record<number, string> = {
  0: "Não localizado",
  1: "Endereço exato",
  2: "Na rua (aproximado)",
  3: "Aproximado pelo CEP",
  4: "Aproximado pelo bairro",
  5: "Só o município",
};

export function rotuloPrecisao(nivel: number, pn = false): string {
  if (pn) return "Bairro / setor censitário (EI)";
  return ROTULO_PRECISAO[nivel] ?? "Não localizado";
}

export function faixaCapital(valor: number | null | undefined): string | null {
  if (valor == null || !Number.isFinite(valor) || valor <= 0) return null;
  if (valor <= 10_000) return "Até R$ 10 mil";
  if (valor <= 100_000) return "R$ 10 mil a R$ 100 mil";
  if (valor <= 1_000_000) return "R$ 100 mil a R$ 1 milhão";
  if (valor <= 10_000_000) return "R$ 1 milhão a R$ 10 milhões";
  return "Acima de R$ 10 milhões";
}

export type AnaliseEntorno = {
  temCoordenada: boolean;
  mesmaAtividade500m: number;
  mesmaAtividade1km: number;
  mesmoSubtipo500m: number;
  mesmoSubtipo1km: number;
  mesmaAtividadeBairro: number;
  setor: {
    populacao: number;
    familias: number;
    rendaPerCapita: number;
  } | null;
  precisao: {
    nivel: number;
    rotulo: string;
  };
};

/**
 * Análise de entorno e concorrência usando 100% os dados já carregados (Receita + Censo IBGE),
 * sem nenhuma requisição externa.
 */
export function analisarEntorno(seg: Segmento, i: number, caixa: Caixa, m: Municipio): AnaliseEntorno {
  const a = seg.a[i]!;
  const pn = Boolean(a & A.pessoaNatural);
  const nivel = pn ? Math.max(4, a >> 5) : a >> 5;
  const bi = seg.bi[i]!;
  const si = seg.si[i]!;
  const subCnae = seg.s[i]!;
  const subTipo = seg.t[i] ?? 0;

  let mesmaAtividadeBairro = 0;
  if (bi !== NENHUM) {
    for (let x = 0; x < seg.n; x++) {
      if (x !== i && seg.bi[x] === bi && seg.s[x] === subCnae) mesmaAtividadeBairro++;
    }
  }

  let mesmaAtividade500m = 0;
  let mesmaAtividade1km = 0;
  let mesmoSubtipo500m = 0;
  let mesmoSubtipo1km = 0;
  const y0 = seg.lat[i]!;
  const temCoordenada = !pn && y0 !== NENHUM && seg.lon[i]! !== NENHUM;

  if (temCoordenada) {
    const lat0 = coordenada(y0, caixa[0], caixa[2]);
    const lon0 = coordenada(seg.lon[i]!, caixa[1], caixa[3]);
    for (let x = 0; x < seg.n; x++) {
      if (x === i) continue;
      const yx = seg.lat[x]!;
      if (yx === NENHUM || seg.lon[x]! === NENHUM) continue;
      const mesmoCnae = seg.s[x] === subCnae;
      const mesmoT = subTipo > 0 && seg.t[x] === subTipo;
      if (!mesmoCnae && !mesmoT) continue;
      const latX = coordenada(yx, caixa[0], caixa[2]);
      const lonX = coordenada(seg.lon[x]!, caixa[1], caixa[3]);
      // Pré-filtro rápido (~1.2km em graus) antes do Haversine
      if (Math.abs(latX - lat0) > 0.012 || Math.abs(lonX - lon0) > 0.014) continue;
      const d = distanciaMetros(lat0, lon0, latX, lonX);
      if (d <= 1000) {
        if (mesmoCnae) mesmaAtividade1km++;
        if (mesmoT) mesmoSubtipo1km++;
        if (d <= 500) {
          if (mesmoCnae) mesmaAtividade500m++;
          if (mesmoT) mesmoSubtipo500m++;
        }
      }
    }
  }

  let setor: AnaliseEntorno["setor"] = null;
  if (si !== NENHUM && m.s.p[si] !== undefined) {
    const fam = (m.s.f[si] ?? []).reduce((acc, v) => acc + v, 0);
    setor = {
      populacao: m.s.p[si] ?? 0,
      familias: fam,
      rendaPerCapita: m.s.r[si] ?? 0,
    };
  }

  return {
    temCoordenada,
    mesmaAtividade500m,
    mesmaAtividade1km,
    mesmoSubtipo500m,
    mesmoSubtipo1km,
    mesmaAtividadeBairro,
    setor,
    precisao: {
      nivel,
      rotulo: rotuloPrecisao(nivel, pn),
    },
  };
}
