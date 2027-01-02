import L from "leaflet";
import type { PMTiles } from "pmtiles";
import { leafletLayer, type Feature, type JsonObject, type PaintRule, type SourceOptions } from "protomaps-leaflet";
import { FUNDO, nomesDoFundo, VIAS } from "./base";
import { corDoPonto, type CorDoPonto, type PropsDoPonto } from "./camadas";
import { azulejos } from "./fonte";

type Tinta = { cor: string | null; forte: boolean; escolhida: boolean };
export type EstiloDeArea = { municipio: (p: JsonObject) => Tinta; setor: (p: JsonObject) => Tinta };
export type EstiloDePonto = {
  cor: CorDoPonto;
  divisoes: Uint8Array;
  situacao: (p: PropsDoPonto) => "normal" | "apagado" | "cliente" | "fora";
};

export type CamadaDeAzulejos = L.GridLayer & {
  /** Troca o estilo e pinta de novo o que está na tela, sem baixar nada. */
  redesenhar: (estilo: EstiloDeArea | EstiloDePonto) => void;
  tocado: (lon: number, lat: number, folga: number) => Feature | undefined;
};

type CamadaProtomaps = L.GridLayer & {
  rerenderTiles: () => void;
  /** Esquece onde os nomes foram postos; a próxima pintura decide de novo. */
  clearLayout: () => void;
  queryTileFeaturesDebug: (lon: number, lat: number, folga?: number) => Map<string, Array<{ feature: Feature; layerName: string }>>;
};

/**
 * O tippecanoe grava a linha da empresa (--use-attribute-for-id=l) como id da feição, não como atributo.
 * Sem isto p.l fica vazio, nenhum ponto bate com a busca e todos são escondidos.
 */
export function propsDoPonto(f: Feature): PropsDoPonto {
  const p = f.props as unknown as PropsDoPonto;
  const id = (f as Feature & { id?: number }).id;
  return typeof p.l === "number" || typeof id !== "number" ? p : { ...p, l: id };
}

type Caminho = Array<Array<{ x: number; y: number }>>;

function tracar(ctx: CanvasRenderingContext2D, geom: Caminho) {
  ctx.beginPath();
  for (const parte of geom) parte.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
}

// O protomaps-leaflet estende o `L` global.
const comLeaflet = () => ((window as unknown as { L: typeof L }).L = L);
// A biblioteca usa uma versão anterior do pmtiles, só no tipo; o método chamado é o mesmo.
const fonte = (p: PMTiles, o: SourceOptions): SourceOptions => ({ ...o, url: p as unknown as SourceOptions["url"] });

export type CamadaDeAreas = CamadaDeAzulejos & { esconderNomes: (oculto: (z: number, nome: string) => boolean) => void };

export function criarAreas(fundo: string | null): CamadaDeAreas {
  comLeaflet();
  let oculto: (z: number, nome: string) => boolean = () => false;
  let estilo: EstiloDeArea | null = null;
  const pintar = (qual: "municipio" | "setor") => ({
    draw(ctx: CanvasRenderingContext2D, geom: Caminho, _: number, f: Feature) {
      if (!estilo) return;
      const t = estilo[qual](f.props);
      tracar(ctx, geom);
      if (t.cor) {
        ctx.globalAlpha = t.forte ? 0.62 : 0.22;
        ctx.fillStyle = t.cor;
        ctx.fill();
      }
      ctx.globalAlpha = t.forte ? 0.8 : 0.4;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = qual === "setor" ? 0.8 : 0.6;
      ctx.stroke();
    },
  });
  // Por último, para o contorno da escolha não ficar embaixo do vizinho.
  const contornar = (qual: "municipio" | "setor") => ({
    draw(ctx: CanvasRenderingContext2D, geom: Caminho, _: number, f: Feature) {
      if (!estilo?.[qual](f.props).escolhida) return;
      tracar(ctx, geom);
      ctx.globalAlpha = qual === "setor" ? 0.35 : 0;
      ctx.fillStyle = "#f97316";
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#c2410c";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    },
  });
  const regra = (dataLayer: string, symbolizer: PaintRule["symbolizer"]): PaintRule => ({ dataSource: "areas", dataLayer, symbolizer });
  const sources: Record<string, SourceOptions> = { areas: fonte(azulejos("areas"), { maxDataZoom: 12, levelDiff: 1 }) };
  if (fundo) sources.base = { url: fundo, maxDataZoom: 14, levelDiff: 1 };
  const camada = leafletLayer({
    sources,
    paintRules: [
      ...FUNDO,
      regra("municipios", pintar("municipio")),
      regra("setores", pintar("setor")),
      ...VIAS,
      regra("municipios", contornar("municipio")),
      regra("setores", contornar("setor")),
    ],
    labelRules: nomesDoFundo((z, nome) => oculto(z, nome)),
    backgroundColor: "#f4f6f9",
    attribution: "",
    noWrap: true,
    devicePixelRatio: Math.min(2, window.devicePixelRatio),
  }) as unknown as CamadaProtomaps;
  return Object.assign(completar(camada, "areas", (novo) => (estilo = novo as EstiloDeArea)), {
    esconderNomes(novo: (z: number, nome: string) => boolean) {
      oculto = novo;
      camada.clearLayout();
      camada.rerenderTiles();
    },
  });
}

export function criarPontos(zoom: number): CamadaDeAzulejos {
  comLeaflet();
  let estilo: EstiloDePonto | null = null;
  const camada = leafletLayer({
    sources: { pontos: fonte(azulejos("pontos"), { maxDataZoom: 15, levelDiff: 0 }) },
    paintRules: [
      {
        dataSource: "pontos",
        dataLayer: "e",
        symbolizer: {
          draw(ctx: CanvasRenderingContext2D, geom: Caminho, z: number, f: Feature) {
            if (!estilo) return;
            const p = propsDoPonto(f);
            const s = estilo.situacao(p);
            if (s === "fora") return;
            const { x, y } = geom[0]![0]!;
            ctx.globalAlpha = s === "apagado" ? 0.35 : 1;
            ctx.beginPath();
            ctx.arc(x, y, z >= 17 ? 7 : z === 16 ? 5.5 : 4.5, 0, 2 * Math.PI);
            ctx.fillStyle = s === "cliente" ? "#f5b301" : corDoPonto(estilo.cor, p, estilo.divisoes);
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = s === "cliente" ? "#0f1b33" : "#ffffff";
            ctx.stroke();
          },
        },
      },
    ],
    labelRules: [],
    minZoom: zoom,
    attribution: "",
    noWrap: true,
    devicePixelRatio: Math.min(2, window.devicePixelRatio),
    pane: "overlayPane",
  }) as unknown as CamadaProtomaps;
  return completar(camada, "pontos", (novo) => (estilo = novo as EstiloDePonto), (f) => estilo?.situacao(propsDoPonto(f)) !== "fora");
}

function completar(
  camada: CamadaProtomaps,
  origem: string,
  guardar: (e: EstiloDeArea | EstiloDePonto) => void,
  vale: (f: Feature) => boolean = () => true,
): CamadaDeAzulejos {
  return Object.assign(camada, {
    redesenhar(e: EstiloDeArea | EstiloDePonto) {
      guardar(e);
      camada.rerenderTiles();
    },
    tocado: (lon: number, lat: number, folga: number) =>
      camada.queryTileFeaturesDebug(lon, lat, folga).get(origem)?.map((x) => x.feature).filter(vale).at(-1),
  });
}
