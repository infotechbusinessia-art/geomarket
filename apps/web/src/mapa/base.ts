import {
  CenteredTextSymbolizer,
  LineLabelSymbolizer,
  LineSymbolizer,
  PolygonSymbolizer,
  type Feature,
  type LabelRule,
  type PaintRule,
} from "protomaps-leaflet";

/** Mapa de fundo: azulejos vetoriais gratuitos do OpenFreeMap (dados do OpenStreetMap), desenhados com as nossas cores. */
const TILEJSON = "https://tiles.openfreemap.org/planet";
export const CREDITOS_DO_MAPA =
  '<a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a> (<a href="https://opendatacommons.org/licenses/odbl/" target="_blank" rel="noreferrer">ODbL</a>) · Fonte: IBGE, CNEFE, Censo 2022 · Receita Federal';

/** O endereço dos azulejos muda a cada atualização do OpenFreeMap. Sem ele, o mapa segue só com as nossas camadas. */
export async function enderecoDoFundo(): Promise<string | null> {
  try {
    const r = await fetch(TILEJSON, { signal: AbortSignal.timeout(6000) });
    return ((await r.json()) as { tiles: string[] }).tiles[0] ?? null;
  } catch {
    return null;
  }
}

const classe = (...nomes: string[]) => {
  const s = new Set(nomes);
  return (_: number, f: Feature) => s.has(String(f.props.class));
};
const area = (cor: string) => new PolygonSymbolizer({ fill: cor });
/** Largura que cresce com a aproximação: de `a` no zoom `z0` até `b` no 18. */
const largura = (z0: number, a: number, b: number) => (z: number) => a + (b - a) * Math.min(1, Math.max(0, (z - z0) / (18 - z0)));
const linha = (cor: string, w: (z: number) => number) => new LineSymbolizer({ color: cor, width: w, lineCap: "round", lineJoin: "round" });
const naoETunel = (f: Feature) => f.props.brunnel !== "tunnel";
const via = (...nomes: string[]) => {
  const e = classe(...nomes);
  return (z: number, f: Feature) => e(z, f) && naoETunel(f);
};

const GRANDES = ["motorway", "trunk"];
const MEDIAS = ["primary", "secondary"];
const base = <T extends object>(r: T) => ({ dataSource: "base", ...r });

/** Terra, água e verde, embaixo das nossas áreas coloridas. */
export const FUNDO: PaintRule[] = [
  base({ dataLayer: "landcover", symbolizer: area("#e9efe4"), filter: classe("wood", "grass") }),
  base({ dataLayer: "park", symbolizer: area("#e1ecd9") }),
  base({ dataLayer: "landuse", symbolizer: area("#eceef2"), filter: classe("industrial", "commercial", "retail"), minzoom: 11 }),
  base({ dataLayer: "water", symbolizer: area("#c5dcee") }),
  base({ dataLayer: "waterway", symbolizer: linha("#c5dcee", largura(8, 0.6, 3)), minzoom: 9 }),
];

/** Ruas e divisas, em cima delas. */
export const VIAS: PaintRule[] = [
  base({ dataLayer: "building", symbolizer: new PolygonSymbolizer({ fill: "#d9dee7", opacity: 0.55 }), minzoom: 15 }),
  base({ dataLayer: "transportation", symbolizer: linha("#c9d0dc", largura(12, 0.4, 7)), minzoom: 13, filter: via("minor", "service", "tertiary") }),
  base({ dataLayer: "transportation", symbolizer: linha("#ffffff", largura(12, 0.2, 5.5)), minzoom: 14, filter: via("minor", "tertiary") }),
  base({ dataLayer: "transportation", symbolizer: linha("#bcc5d4", largura(9, 0.7, 11)), minzoom: 9, filter: via(...MEDIAS) }),
  base({ dataLayer: "transportation", symbolizer: linha("#ffffff", largura(11, 0.3, 8)), minzoom: 12, filter: via(...MEDIAS) }),
  base({ dataLayer: "transportation", symbolizer: linha("#a9b4c7", largura(5, 0.6, 14)), minzoom: 5, filter: via(...GRANDES) }),
  base({ dataLayer: "transportation", symbolizer: linha("#f7f8fb", largura(9, 0.3, 10)), minzoom: 10, filter: via(...GRANDES) }),
  base({ dataLayer: "boundary", symbolizer: new LineSymbolizer({ color: "#7c89a1", width: 1 }), filter: (_, f) => Number(f.props.admin_level) <= 4 && !f.props.maritime }),
];

const FONTE = '"Figtree Variable", system-ui, sans-serif';
const nome = (tamanho: number | ((z: number) => number), cor = "#33415c", peso = 600) =>
  new CenteredTextSymbolizer({ labelProps: ["name:pt", "name"], fontFamily: FONTE, fontSize: tamanho, fontWeight: peso, fill: cor, stroke: "#ffffff", width: 3 });

const maiorPrimeiro: LabelRule["sort"] = (a, b) => Number(a.rank ?? 99) - Number(b.rank ?? 99);

/** `oculto` diz quais cidades já têm o nome escrito por nós naquele zoom. */
export const nomesDoFundo = (oculto: (z: number, nome: string) => boolean): LabelRule[] => {
  const cidade = (c: string) => (z: number, f: Feature) => f.props.class === c && !oculto(z, String(f.props["name:pt"] ?? f.props.name));
  return [
    base({ dataLayer: "place", symbolizer: nome((z: number) => (z >= 9 ? 14 : 12), "#1d2940", 700), filter: cidade("city"), sort: maiorPrimeiro, minzoom: 6, maxzoom: 13 }),
    base({ dataLayer: "place", symbolizer: nome(12), filter: cidade("town"), sort: maiorPrimeiro, minzoom: 9, maxzoom: 14 }),
    base({ dataLayer: "place", symbolizer: nome(11, "#53617b"), filter: classe("suburb", "village"), sort: maiorPrimeiro, minzoom: 12, maxzoom: 15 }),
    base({ dataLayer: "place", symbolizer: nome(11, "#53617b", 500), filter: classe("neighbourhood", "quarter"), minzoom: 14 }),
    base({
      dataLayer: "transportation_name",
      symbolizer: new LineLabelSymbolizer({ labelProps: ["name:pt", "name"], fontFamily: FONTE, fontSize: 11, fontWeight: 500, fill: "#4a5873", stroke: "#ffffff", width: 3 }),
      minzoom: 14,
    }),
  ];
};
