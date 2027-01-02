import { B, NENHUM, UFS, ufDoCodigo, type Cnae } from "@infotech/core";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Feature } from "protomaps-leaflet";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icone } from "../componentes/Icone";
import { coordenada, type Ponto } from "../lib/area";
import { buscarNaArea, BuscaGrande, contarPorMunicipio, linhasDe, pontoDe, porBairro, type Achados } from "../lib/busca";
import { alvoDe, compradoresDe, comTipos, MAX_VERTICES, type Consulta } from "../lib/consulta";
import { curto, empresas, numero, reaisInteiros } from "../lib/formato";
import { brasil, categorias, cnae, consumo, estado, municipio, subtipos } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import { arredondar } from "@infotech/mercado";
import { CREDITOS_DO_MAPA, enderecoDoFundo } from "./base";
import { juntarProximas, LARGURA_DO_NOME, PASSO, PASSO_ESTREITO, type LugarDoNome, type Passo } from "./bolhas";
import {
  CORES,
  faixaDe,
  legendaDosPontos,
  montarPintura,
  SEM_DADO,
  type Camada,
  type CorDoPonto,
  type EmFoco,
  type Pintura,
  type PropsDoPonto,
} from "./camadas";
import { criarAreas, criarPontos, propsDoPonto, type CamadaDeAreas, type CamadaDeAzulejos, type EstiloDeArea, type EstiloDePonto } from "./desenho";

/** De longe, estados e cidades em bolhas; a partir daqui, bairros; e então as empresas na rua. */
const ZOOM_CIDADES = 6;
const ZOOM_SETORES = 12;
const ZOOM_PONTOS = 15;
const BRASIL = L.latLngBounds([-33.8, -73.9], [5.3, -34.8]);

type Ferramenta = "" | "bairros" | "setores" | "raio" | "poligono";
type Bolha = { y: number; x: number; n: number | null; nome: string; escolhida?: boolean; /** Outro estado, em volta do escolhido. */ vizinho?: boolean; lugar?: LugarDoNome; tocar: () => void };
type FichaDoSetor = { tipo: "setor"; m: number; i: number; pop: number; renda: number; consumo: number | null };

export function Mapa({
  consulta: c,
  achados,
  procurando,
  clientes,
  mudar,
  aoVerPonto,
  destaque,
  enquadrarEm = 0,
  aoVerLista,
  children,
}: {
  consulta: Consulta;
  /** Resultado da busca com a área escolhida: é o que fica em destaque. */
  achados: Achados | null;
  /** A busca ainda está carregando: o mapa espera por ela para abrir onde estão as empresas. */
  procurando: boolean;
  /** Linhas da UF que já são clientes de quem está usando. */
  clientes: ReadonlySet<number> | null;
  mudar: (novo: Partial<Consulta>) => void;
  aoVerPonto: (quem: { uf: string; cidade: number; linha: number }) => void;
  /** Empresa apontada na lista. */
  destaque: Ponto | null;
  /** Muda quando o lugar é escolhido fora do mapa (bairro no "Onde"): enquadra de novo. */
  enquadrarEm?: number;
  /** No celular a lista não está à vista: o mapa mostra o total e leva até ela. */
  aoVerLista?: () => void;
  /** Botões da página que ficam sobre o mapa, antes dos controles dele. */
  children?: ReactNode;
}) {
  const caixa = useRef<HTMLDivElement>(null);
  const creditos = useRef<HTMLDivElement>(null);
  const mapa = useRef<L.Map | null>(null);
  const areas = useRef<CamadaDeAreas | null>(null);
  const pontos = useRef<CamadaDeAzulejos | null>(null);
  const [visao, setVisao] = useState<{ z: number; limites: L.LatLngBounds } | null>(null);
  /** Sobe quando as camadas de azulejos entram no mapa: refs sozinhas não disparam o efeito de pintura. */
  const [camadasProntas, setCamadasProntas] = useState(0);
  const [camada, setCamada] = useState<Camada>(c.vendo ? "consumo" : "renda");
  const [cor, setCor] = useState<CorDoPonto>("atividade");
  const [ferramenta, setFerramenta] = useState<Ferramenta>(() => (c.area.tipo === "tudo" ? "" : c.area.tipo));
  const [vertices, setVertices] = useState<Ponto[]>([]);
  const [setor, setSetor] = useState<FichaDoSetor | null>(null);
  /** Estado grande em tela estreita só cabe inteiro de mais longe: as cidades dele aparecem já nesse enquadramento. */
  const [zoomCidades, setZoomCidades] = useState(ZOOM_CIDADES);

  const { dados } = useRecurso(`mapa:${c.uf}`, async () => {
    const [br, e, co, k, cn] = await Promise.all([brasil(), estado(c.uf), consumo(), categorias(), cnae()]);
    return { br, estado: e, consumo: co, categorias: k, cnae: cn };
  });
  const k = dados ? dados.categorias.findIndex((x) => x.id === c.vendo) : -1;
  const codigos = useMemo(() => (dados ? compradoresDe(c, dados.categorias) : []), [dados, c]);
  const { dados: tipos } = useRecurso(c.sub.length ? "subtipos" : null, async () => (await subtipos()).subtipos);
  const chaveCodigos = codigos.join(",");

  // Município em que o mapa está: o escolhido ou, de perto, o que está no centro da tela.
  const noCentro = useMemo(() => {
    if (!dados || !visao || visao.z < ZOOM_SETORES - 1) return null;
    const { lat, lng } = visao.limites.getCenter();
    const e = dados.estado;
    let melhor = -1;
    let perto = Infinity;
    e.cx.forEach(([y0, x0, y1, x1], i) => {
      if (lat < y0 || lat > y1 || lng < x0 || lng > x1) return;
      const d = Math.hypot(e.lat[i]! - lat, e.lon[i]! - lng);
      if (d < perto) [melhor, perto] = [i, d];
    });
    return melhor < 0 ? null : e.ib[melhor]!;
  }, [dados, visao]);
  const ib = c.cidade ?? noCentro;
  const { dados: foco } = useRecurso<EmFoco | null>(dados && ib ? `foco:${ib}` : null, async () => {
    const i = dados!.estado.ib.indexOf(ib!);
    return i < 0 ? null : { uf: c.uf, ib: ib!, m: await municipio(dados!.estado, i) };
  });
  const { dados: porCidade } = useRecurso(dados ? `cidades:${c.uf}:${chaveCodigos}:${c.sub}` : null, () => contarPorMunicipio(c.uf, codigos, c.sub));

  // Contagem por bairro com os filtros ligados, sem o recorte da área: escolher um bairro não zera os vizinhos.
  const chaveFiltros = JSON.stringify([c.uf, foco?.ib, chaveCodigos, c.sub, c.contato, c.porte, c.idade, c.site, c.reputacao, c.semSancao, c.cardapio, c.semContador, c.ei]);
  const { dados: daCidade } = useRecurso(foco && visao && visao.z >= ZOOM_SETORES ? `bairros:${chaveFiltros}` : null, () =>
    buscarNaArea({ ...c, cidade: foco!.ib, area: { tipo: "tudo" } }).catch((erro) => {
      if (erro instanceof BuscaGrande) return null;
      throw erro;
    }),
  );

  const pintura = useMemo(
    () =>
      dados &&
      montarPintura(camada, { ...dados, k, nomeCategoria: dados.categorias[k]?.nome ?? null, foco }),
    [dados, camada, k, foco],
  );

  /** Lugar trocado com o mapa escondido (celular, na lista): sem tamanho não dá para enquadrar; fica para quando ele aparecer. */
  const enquadrarDepois = useRef(false);
  const reenquadrar = useRef<() => void>(() => {});

  // O mapa em si, uma vez só.
  useEffect(() => {
    const m = L.map(caixa.current!, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 3,
      maxZoom: 18,
      maxBounds: BRASIL.pad(0.3),
      maxBoundsViscosity: 0.8,
      worldCopyJump: false,
      zoomSnap: 1,
    }).fitBounds(BRASIL);
    const credito = L.control.attribution({ prefix: '<a href="https://leafletjs.com" target="_blank" rel="noreferrer">Leaflet</a>' }).addAttribution(CREDITOS_DO_MAPA).addTo(m);
    // Os créditos ficam embaixo dos nossos painéis, na mesma pilha: nenhum painel os cobre, quebrem em quantas linhas for.
    creditos.current!.append(credito.getContainer()!);
    mapa.current = m;
    let vivo = true;
    void enderecoDoFundo().then((url) => {
      if (!vivo) return;
      areas.current = criarAreas(url);
      areas.current.addTo(m);
      pontos.current = criarPontos(ZOOM_PONTOS);
      pontos.current.addTo(m);
      setCamadasProntas((n) => n + 1);
      setVisao({ z: m.getZoom(), limites: m.getBounds() });
    });
    const moveu = () => setVisao({ z: m.getZoom(), limites: m.getBounds() });
    m.on("moveend", moveu);
    const tamanho = new ResizeObserver(() => {
      m.invalidateSize();
      if (enquadrarDepois.current && m.getSize().x) reenquadrar.current();
    });
    tamanho.observe(caixa.current!);
    return () => {
      vivo = false;
      tamanho.disconnect();
      m.remove();
      mapa.current = areas.current = pontos.current = null;
    };
  }, []);

  // Pontos que marcam a área escolhida por bairro ou setor, para enquadrar só ela.
  const pontosDaArea = useMemo((): Ponto[] => {
    const { area } = c;
    if (!foco || foco.ib !== c.cidade || (area.tipo !== "bairros" && area.tipo !== "setores")) return [];
    const e = dados?.estado;
    const i = e ? e.ib.indexOf(foco.ib) : -1;
    if (!e || i < 0) return [];
    const m = foco.m;
    const pts: Ponto[] = [];
    const setores = new Set<number>();
    if (area.tipo === "setores") area.si.forEach((si) => setores.add(si));
    else {
      const bairros = new Set(area.bi);
      m.s.b.forEach((b, si) => bairros.has(b) && setores.add(si));
      // Bairro sem setor ligado (só o nome no cadastro): usa o centro do bairro.
      for (const bi of area.bi) {
        const y = m.b.y[bi];
        const x = m.b.x[bi];
        if (y != null && x != null) pts.push([y, x]);
      }
    }
    const caixa = e.cx[i]!;
    for (const si of setores) {
      const y = m.s.y[si];
      const x = m.s.x[si];
      if (y == null || x == null || y === NENHUM || x === NENHUM) continue;
      pts.push([coordenada(y, caixa[0], caixa[2]), coordenada(x, caixa[1], caixa[3])]);
    }
    return pts;
  }, [c, foco, dados]);
  const areaPorDivisao = c.area.tipo === "bairros" || c.area.tipo === "setores";
  // O enquadramento lê sempre o estado mais novo, mas só roda quando o lugar muda ou no botão de centralizar.
  const atual = useRef({ c, foco, pontosDaArea, areaPorDivisao, achados });
  atual.current = { c, foco, pontosDaArea, areaPorDivisao, achados };
  /** Lugar cujo enquadramento ainda espera os bairros ou setores escolhidos carregarem. */
  const esperandoArea = useRef<string | null>(null);

  // Enquadra o lugar escolhido quando ele muda.
  const enquadrar = useCallback(() => {
    const m = mapa.current;
    if (!m || !dados) return;
    enquadrarDepois.current = !caixa.current?.clientWidth;
    if (enquadrarDepois.current) return;
    const e = dados.estado;
    const { c, foco, pontosDaArea, areaPorDivisao, achados } = atual.current;
    const { area } = c;
    if (area.tipo === "raio") return void m.fitBounds(L.latLng(area.centro).toBounds(area.km * 2000), { padding: [20, 20] });
    if (area.tipo === "poligono") return void m.fitBounds(L.latLngBounds(area.pontos), { padding: [20, 20] });
    if (pontosDaArea.length) {
      // Bairro ou setor escolhido: mostra a área, de perto o bastante para ver as empresas.
      const limites = L.latLngBounds(pontosDaArea);
      if (limites.getNorth() - limites.getSouth() < 0.002 && limites.getEast() - limites.getWest() < 0.002) m.setView(limites.getCenter(), ZOOM_PONTOS);
      else m.fitBounds(limites.pad(0.15), { maxZoom: 16, padding: [20, 20] });
      // As empresas só aparecem a partir do zoom dos pontos: abre já nesse nível, onde há mais empresas da busca à vista.
      if (m.getZoom() < ZOOM_PONTOS) {
        const empresas = achados ? pontosDos(e, achados) : [];
        m.setView(maisCheio(m, empresas.length ? empresas : pontosDaArea), ZOOM_PONTOS);
      }
      return;
    }
    // A área por bairro ou setor ainda está carregando: espera, para não abrir a cidade inteira antes.
    if (areaPorDivisao && c.cidade !== null && (!foco || foco.ib !== c.cidade)) {
      esperandoArea.current = `${c.uf}:${c.cidade}`;
      return;
    }
    const i = c.cidade === null ? -1 : e.ib.indexOf(c.cidade);
    if (i >= 0) {
      const [y0, x0, y1, x1] = e.cx[i]!;
      // Município grande e vazio: abrir na sede mostra mais do que o território inteiro.
      const grande = y1 - y0 > 0.5 || x1 - x0 > 0.5;
      if (grande) m.setView([e.lat[i]!, e.lon[i]!], 12);
      else m.fitBounds([[y0, x0], [y1, x1]], { maxZoom: 14 });
      return;
    }
    const caixas = e.cx;
    const inteiro = L.latLngBounds(
      [Math.min(...caixas.map((x) => x[0])), Math.min(...caixas.map((x) => x[1]))],
      [Math.max(...caixas.map((x) => x[2])), Math.max(...caixas.map((x) => x[3]))],
    );
    // Um nível inteiro de zoom é o dobro do tamanho: por poucos pixels o estado abriria pequeno, no meio do país. Só aqui
    // o zoom é quebrado; qualquer aproximação depois volta aos níveis inteiros, em que o fundo é mais nítido.
    const pe = creditos.current?.parentElement?.offsetHeight ?? 0;
    m.options.zoomSnap = 0.1;
    m.fitBounds(inteiro, { paddingTopLeft: [6, 64], paddingBottomRight: [6, Math.min(pe, m.getSize().y / 4)] });
    setZoomCidades(Math.min(ZOOM_CIDADES, m.getBoundsZoom(inteiro, false, L.point(12, 64 + Math.min(pe, m.getSize().y / 4)))));
    m.options.zoomSnap = 1;
    // Só o lugar: mexer na área não pode tirar o mapa de onde a pessoa está.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dados]);
  reenquadrar.current = enquadrar;
  useEffect(() => {
    esperandoArea.current = null;
    enquadrar();
  }, [enquadrar, c.uf, c.cidade]);
  // Bairro escolhido no "Onde": vai até ele quando os dados da área chegam.
  const pedidoVisto = useRef(enquadrarEm);
  useEffect(() => {
    if (pedidoVisto.current === enquadrarEm) return;
    if (areaPorDivisao && (procurando || (!pontosDaArea.length && (!foco || foco.ib !== c.cidade)))) return;
    pedidoVisto.current = enquadrarEm;
    esperandoArea.current = null;
    enquadrar();
  }, [enquadrarEm, enquadrar, pontosDaArea, foco, areaPorDivisao, c.cidade, procurando]);
  // Recarregar a página com bairros escolhidos: enquadra a área assim que os dados dela chegam, uma vez só.
  useEffect(() => {
    if (esperandoArea.current === null || esperandoArea.current !== `${c.uf}:${c.cidade}`) return;
    if (procurando || (!pontosDaArea.length && (!foco || foco.ib !== c.cidade))) return;
    esperandoArea.current = null;
    enquadrar();
  }, [enquadrar, pontosDaArea, foco, c.uf, c.cidade, procurando]);
  useEffect(() => setSetor(null), [c.uf, c.cidade, ferramenta]);
  // Bairro escolhido no "Onde", com o mapa já aberto: o controle e o aviso acompanham.
  useEffect(() => {
    if (c.area.tipo !== "tudo") setFerramenta(c.area.tipo);
  }, [c.area.tipo]);

  // Cores das áreas.
  const selSetores = c.area.tipo === "setores" ? c.area.si : null;
  const selBairros = c.area.tipo === "bairros" ? c.area.bi : null;
  // Cidade que já tem nome na bolha não repete o nome do fundo embaixo dela.
  const nasBolhas = useMemo(() => new Set(dados?.estado.nome), [dados]);
  useEffect(() => {
    if (camadasProntas) areas.current?.esconderNomes((z, nome) => z < ZOOM_SETORES && nasBolhas.has(nome));
  }, [camadasProntas, nasBolhas]);
  useEffect(() => {
    if (!camadasProntas || !areas.current || !dados) return;
    const setores = new Set(selSetores);
    const bairros = new Set(selBairros);
    areas.current.redesenhar(
      estiloDasAreas(pintura, dados.estado.uf, c.cidade, (m, i) =>
        m === c.cidade && (setores.has(i) || (bairros.size > 0 && foco?.ib === m && bairros.has(foco.m.s.b[i]!))),
      ),
    );
  }, [camadasProntas, pintura, dados, c.cidade, selSetores, selBairros, foco]);

  // Pontos na rua.
  const emDestaque = useMemo(() => (achados && c.area.tipo !== "tudo" ? new Set(linhasDe(achados)) : null), [achados, c.area.tipo]);
  const linhasDaCidade = useMemo(() => (daCidade ? new Set(linhasDe(daCidade)) : null), [daCidade]);
  const divisoes = useMemo(() => dados && divisoesDas(dados.cnae), [dados]);
  useEffect(() => {
    if (!camadasProntas || !pontos.current || !dados || !divisoes) return;
    const uf = UFS[c.uf]!.codigo;
    // O ponto só sabe a atividade: fora da cidade em foco, o tipo escolhido vale pelas atividades dele.
    const passa = filtroDoPonto(c, comTipos(alvoDe(codigos, dados.cnae), c.sub, tipos ?? [], dados.cnae).subs, Number(dados.br.versao.slice(0, 4)));
    const [de, ate] = faixaDeLinhas(foco);
    const passaForaDaCidade = (p: PropsDoPonto) => (p.l < de || p.l >= ate) && passa(p);
    const estilo: EstiloDePonto = {
      cor,
      divisoes,
      situacao: (p) => {
        if (p.u !== uf) return passa(p) ? "normal" : "fora";
        const vale = linhasDaCidade ? linhasDaCidade.has(p.l) || passaForaDaCidade(p) : passa(p);
        if (!vale) return "fora";
        if (clientes?.has(p.l)) return "cliente";
        return emDestaque && !emDestaque.has(p.l) ? "apagado" : "normal";
      },
    };
    pontos.current.redesenhar(estilo);
  }, [camadasProntas, dados, divisoes, c, codigos, tipos, cor, linhasDaCidade, emDestaque, clientes, foco]);

  // Bolhas com contagem.
  useEffect(() => {
    const m = mapa.current;
    if (!m || !dados || !visao) return;
    const { estado: e, br } = dados;
    const { z, limites } = visao;
    const bolhas: Bolha[] = [];
    const tela = limites.pad(0.1);
    const visivel = (y: number, x: number) => tela.contains([y, x]);
    const passo = window.innerWidth < 700 ? PASSO_ESTREITO : PASSO;
    if (z < ZOOM_SETORES) {
      for (const [uf, info] of Object.entries(UFS)) {
        if (uf === c.uf && z >= zoomCidades) continue;
        if (!visivel(info.lat, info.lon)) continue;
        const t = br.ufs[uf];
        if (!t) continue;
        const n = c.setores.length || c.sub.length ? (uf === c.uf ? (porCidade?.n.reduce((a, b) => a + b, 0) ?? null) : null) : k >= 0 && !c.todos && t.comp[k] ? t.comp[k]! : t.v;
        bolhas.push({ y: info.lat, x: info.lon, n, nome: uf, escolhida: uf === c.uf, vizinho: z >= zoomCidades, lugar: "baixo", tocar: () => mudar({ uf, cidade: null, area: { tipo: "tudo" } }) });
      }
    }
    if (z >= zoomCidades && z < ZOOM_SETORES && porCidade) {
      const vizinhos = bolhas.map((b) => pontoNaTela(m, b));
      bolhas.push(
        ...agrupar(
          m,
          e.ib.flatMap((codigo, i) =>
            porCidade.n[i]
              ? [
                  {
                    y: e.lat[i]!,
                    x: e.lon[i]!,
                    n: porCidade.n[i]!,
                    nome: e.nome[i]!,
                    escolhida: codigo === c.cidade,
                    tocar: () => mudar({ cidade: codigo, area: { tipo: "tudo" } }),
                  },
                ]
              : [],
          ),
          passo,
          vizinhos,
        ).filter((b) => visivel(b.y, b.x)),
      );
    }
    if (z >= ZOOM_SETORES && z < ZOOM_PONTOS && foco) {
      const n = daCidade ? porBairro(daCidade, e.ib.indexOf(foco.ib), foco.m.b.n.length) : null;
      const escolhidos = new Set(selBairros);
      bolhas.push(
        ...agrupar(
          m,
          foco.m.b.n.flatMap((nome, bi) => {
            const [y, x] = [foco.m.b.y[bi], foco.m.b.x[bi]];
            const total = n ? n[bi]! : foco.m.b.v[bi]!;
            if (y == null || x == null || !total) return [];
            return [
              {
                y,
                x,
                n: total,
                nome,
                escolhida: escolhidos.has(bi),
                tocar: () => {
                  const novos = escolhidos.has(bi) ? [...escolhidos].filter((b) => b !== bi) : [...escolhidos, bi].sort((a, b) => a - b);
                  setFerramenta("bairros");
                  mudar({ cidade: foco.ib, area: novos.length ? { tipo: "bairros", bi: novos } : { tipo: "tudo" } });
                },
              },
            ];
          }),
          passo,
        ).filter((b) => visivel(b.y, b.x)),
      );
    }
    const grupo = L.layerGroup(bolhas.map((b) => marcador(b, ladoDa(b, passo)))).addTo(m);
    return () => void grupo.remove();
  }, [visao, dados, porCidade, daCidade, foco, c.uf, c.cidade, c.setores, c.sub, c.todos, k, selBairros, mudar, zoomCidades]);

  // Desenho da área: círculo ou polígono, com os vértices que já foram tocados.
  useEffect(() => {
    const m = mapa.current;
    if (!m) return;
    const estilo: L.PathOptions = { color: "#c2410c", weight: 3, fillColor: "#f97316", fillOpacity: 0.12, interactive: false };
    const formas: L.Layer[] = [];
    if (vertices.length) {
      formas.push(L.polygon(vertices, { ...estilo, dashArray: "6 6" }));
      vertices.forEach((v) => formas.push(L.circleMarker(v, { ...estilo, radius: 6, fillOpacity: 1, fillColor: "#fff" })));
    } else if (c.area.tipo === "raio") formas.push(L.circle(c.area.centro, { ...estilo, radius: c.area.km * 1000 }));
    else if (c.area.tipo === "poligono") formas.push(L.polygon(c.area.pontos, estilo));
    const grupo = L.layerGroup(formas).addTo(m);
    return () => void grupo.remove();
  }, [c.area, vertices]);

  // Empresa apontada na lista: um anel no ponto dela, sem mexer no enquadramento.
  useEffect(() => {
    const m = mapa.current;
    if (!m || !destaque) return;
    const anel = L.circleMarker(destaque, { radius: 11, color: "#c2410c", weight: 4, fillColor: "#fff", fillOpacity: 0.6, interactive: false }).addTo(m);
    return () => void anel.remove();
  }, [destaque]);

  // Toque no mapa.
  const tocar = useRef<(e: L.LeafletMouseEvent) => void>(() => {});
  tocar.current = ({ latlng: { lat, lng } }) => {
    const m = mapa.current!;
    const z = m.getZoom();
    if (ferramenta === "raio") {
      const km = c.area.tipo === "raio" ? c.area.km : z >= 14 ? 1 : z >= 12 ? 3 : 10;
      return mudar({ area: { tipo: "raio", centro: [lat, lng], km } });
    }
    if (ferramenta === "poligono") {
      if (vertices.length >= MAX_VERTICES) return;
      return setVertices((v) => [...v, [lat, lng]]);
    }
    const f = areas.current?.tocado(lng, lat, 1) as Feature | undefined;
    if (z >= ZOOM_PONTOS) {
      const achado = pontos.current?.tocado(lng, lat, 14) as Feature | undefined;
      const cidade = f ? Number(f.props.m) : ib;
      if (achado && cidade) {
        const p = propsDoPonto(achado);
        setSetor(null);
        return aoVerPonto({ uf: ufDoCodigo(p.u), cidade, linha: p.l });
      }
    }
    if (!f) return;
    const m7 = Number(f.props.m);
    if (z < ZOOM_SETORES) return mudar({ uf: ufDoCodigo(m7), cidade: m7, area: { tipo: "tudo" } });
    const i = Number(f.props.i);
    if (ferramenta === "setores") return alternarSetor(m7, i);
    setSetor({
      tipo: "setor",
      m: m7,
      i,
      pop: Number(f.props.p),
      renda: Number(f.props.r),
      consumo: pintura?.camada === "consumo" ? pintura.setor(m7, i, Number(f.props.p), Number(f.props.r), String(f.props.c)) : null,
    });
  };
  const alternarSetor = (m7: number, i: number) => {
    const atuais = c.cidade === m7 && c.area.tipo === "setores" ? c.area.si : [];
    const si = atuais.includes(i) ? atuais.filter((x) => x !== i) : [...atuais, i].sort((a, b) => a - b);
    setFerramenta("setores");
    mudar({ uf: ufDoCodigo(m7), cidade: m7, area: si.length ? { tipo: "setores", si } : { tipo: "tudo" } });
  };
  useEffect(() => {
    const m = mapa.current!;
    const f = (e: L.LeafletMouseEvent) => tocar.current(e);
    m.on("click", f);
    return () => void m.off("click", f);
  }, []);

  const escolherFerramenta = (nova: Ferramenta) => {
    setFerramenta(nova);
    setVertices([]);
    if (nova !== c.area.tipo) mudar({ area: { tipo: "tudo" } });
    const m = mapa.current;
    if (m && (nova === "bairros" || nova === "setores") && m.getZoom() < ZOOM_SETORES && c.cidade !== null) {
      m.setZoom(nova === "setores" ? 14 : 13);
    }
  };
  const z = visao?.z ?? 4;
  const legenda = pintura && (z >= ZOOM_SETORES ? pintura.cortesSetor : pintura.cortesMunicipio);
  const [acao, aviso] =
    z < zoomCidades
      ? ["Toque em um estado.", ""]
      : z < ZOOM_SETORES
        ? ["Toque em uma cidade.", "Os números incluem os empresários individuais e não usam os filtros."]
        : z < ZOOM_PONTOS
          ? ["Toque no número de um bairro para buscar só nele.", "Aproxime para ver as empresas."]
          : ["Cada ponto é uma empresa com endereço localizado.", "Toque para ver."];
  const verLista = aoVerLista && achados && (
    <button type="button" className="botao" onClick={aoVerLista}>
      Ver lista
    </button>
  );

  return (
    <div className="mapa">
      <div ref={caixa} className="mapa-area" role="region" aria-label="Mapa de empresas" />

      <div className="mapa-controles">
        {children}
        <label className="mapa-campo">
          <span>Cor do mapa</span>
          <select value={camada} onChange={(e) => setCamada(e.target.value as Camada)}>
            <option value="renda">Renda</option>
            <option value="populacao">Moradores</option>
            <option value="consumo" disabled={k < 0}>
              Consumo{k < 0 && " (escolha o que vende)"}
            </option>
            <option value="oportunidade" disabled={k < 0}>
              Oportunidade{k < 0 && " (escolha o que vende)"}
            </option>
            <option value="">Sem cor</option>
          </select>
          <Icone nome="baixo" tamanho={16} />
        </label>
        <label className="mapa-campo">
          <span>Escolher área por</span>
          <select value={ferramenta} onChange={(e) => escolherFerramenta(e.target.value as Ferramenta)}>
            <option value="">{c.cidade === null ? "Estado inteiro" : "Cidade inteira"}</option>
            <option value="bairros">Bairros</option>
            <option value="setores">Quarteirões (setores)</option>
            <option value="raio">Raio</option>
            <option value="poligono">Desenho</option>
          </select>
          <Icone nome="baixo" tamanho={16} />
        </label>
        {z >= ZOOM_PONTOS && (
          <label className="mapa-campo">
            <span>Cor dos pontos</span>
            <select value={cor} onChange={(e) => setCor(e.target.value as CorDoPonto)}>
              <option value="atividade">Por atividade</option>
              <option value="porte">Por porte</option>
              <option value="dados">Por nível de dados</option>
            </select>
            <Icone nome="baixo" tamanho={16} />
          </label>
        )}
      </div>

      <div className="mapa-botoes">
        <button type="button" className="botao-icone" aria-label="Aproximar" onClick={() => mapa.current?.zoomIn()}>
          <Icone nome="mais" />
        </button>
        <button type="button" className="botao-icone" aria-label="Afastar" onClick={() => mapa.current?.zoomOut()}>
          <Icone nome="menos" />
        </button>
        <button type="button" className="botao-icone" aria-label="Centralizar no lugar escolhido" onClick={enquadrar}>
          <Icone nome="centro" />
        </button>
      </div>

      <div className="mapa-pe">
        <div className="mapa-paineis">
          <div className="mapa-legendas">
            {z >= ZOOM_PONTOS && (
              <details className="mapa-legenda mapa-legenda-pontos">
                <summary>
                  <span>
                    Pontos<span className="nome-longo"> no mapa</span>
                  </span>
                  <span className="mapa-rampa" aria-hidden="true">
                    {legendaDosPontos(cor).map(([nome, x]) => (
                      <i key={nome} style={{ background: x }} />
                    ))}
                  </span>
                </summary>
                <ul>
                  {legendaDosPontos(cor).map(([nome, x]) => (
                    <li key={nome}>
                      <i style={{ background: x }} />
                      {nome}
                    </li>
                  ))}
                  {clientes && clientes.size > 0 && (
                    <li>
                      <i className="ponto-cliente" />
                      Já é seu cliente
                    </li>
                  )}
                </ul>
              </details>
            )}
            {pintura && legenda && legenda.length > 0 && z >= 4 && (
              <details className="mapa-legenda">
                <summary>
                  <span className="nome-longo">{pintura.titulo}</span>
                  <span className="nome-curto">{NOME_CURTO[pintura.camada]}</span>
                  <span className="mapa-rampa" aria-hidden="true">
                    {CORES.map((x) => (
                      <i key={x} style={{ background: x }} />
                    ))}
                  </span>
                </summary>
                <ol>
                  {CORES.map((x, i) => (
                    <li key={x}>
                      <i style={{ background: x }} />
                      {i === 0 ? `até ${pintura.escrever(legenda[0]!)}` : `${i === CORES.length - 1 ? "mais de " : ""}${pintura.escrever(legenda[i - 1]!)}`}
                    </li>
                  ))}
                </ol>
                {z >= ZOOM_SETORES && pintura.aviso && <small>{pintura.aviso}</small>}
              </details>
            )}
          </div>

          {ferramenta === "raio" && (
            <div className="mapa-ficha">
              {c.area.tipo === "raio" ? (
                <label className="mapa-raio">
                  <strong>{c.area.km.toLocaleString("pt-BR")} km em volta do ponto</strong>
                  <input
                    type="range"
                    min={0}
                    max={RAIOS.length - 1}
                    value={maisPerto(c.area.km)}
                    onChange={(e) => c.area.tipo === "raio" && mudar({ area: { ...c.area, km: RAIOS[Number(e.target.value)]! } })}
                  />
                </label>
              ) : (
                <p>
                  <strong>Toque no centro do raio</strong>
                  Depois ajuste a distância.
                </p>
              )}
              {c.area.tipo === "raio" && verLista}
            </div>
          )}
          {ferramenta === "poligono" && (
            <div className="mapa-ficha">
              <p>
                <strong>{vertices.length ? `${vertices.length} pontos marcados` : c.area.tipo === "poligono" ? "Área desenhada" : "Toque em volta da área"}</strong>
                {vertices.length < 3 ? "Marque pelo menos três pontos." : "Conclua quando fechar a volta."}
              </p>
              <span className="acoes">
                {vertices.length > 0 && (
                  <button type="button" className="botao botao-claro" onClick={() => setVertices((v) => v.slice(0, -1))}>
                    Desfazer
                  </button>
                )}
                {vertices.length >= 3 && (
                  <button
                    type="button"
                    className="botao"
                    onClick={() => {
                      mudar({ area: { tipo: "poligono", pontos: vertices } });
                      setVertices([]);
                    }}
                  >
                    Concluir
                  </button>
                )}
                {!vertices.length && c.area.tipo === "poligono" && verLista}
              </span>
            </div>
          )}
          {(ferramenta === "bairros" || ferramenta === "setores") && (
            <div className="mapa-ficha">
              <p>
                <strong>
                  {c.area.tipo === "bairros"
                    ? `${numero(c.area.bi.length)} ${c.area.bi.length === 1 ? "bairro escolhido" : "bairros escolhidos"}`
                    : c.area.tipo === "setores"
                      ? `${numero(c.area.si.length)} ${c.area.si.length === 1 ? "setor escolhido" : "setores escolhidos"}`
                      : ferramenta === "bairros"
                        ? "Toque nos números dos bairros"
                        : "Toque nas áreas coloridas"}
                </strong>
                {z < ZOOM_SETORES ? "Aproxime o mapa até ver a cidade por dentro." : c.area.tipo === "tudo" ? "Toque de novo para tirar." : <span className="mapa-dica">Toque de novo para tirar.</span>}
              </p>
              {c.area.tipo !== "tudo" && (
                <span className="acoes">
                  <button type="button" className="botao botao-claro" onClick={() => mudar({ area: { tipo: "tudo" } })}>
                    Limpar
                  </button>
                  {verLista}
                </span>
              )}
            </div>
          )}
          {setor && !ferramenta && (
            <div className="mapa-ficha" role="status">
              <p>
                <strong>{numero(arredondar(setor.pop))} moradores nesta área</strong>
                {setor.renda ? `Renda de ${reaisInteiros(arredondar(setor.renda))} por pessoa` : "Sem renda informada"}
                {setor.consumo ? ` · consumo de ${reaisInteiros(arredondar(setor.consumo))} por mês` : ""}
              </p>
              <button type="button" className="botao botao-claro" onClick={() => alternarSetor(setor.m, setor.i)}>
                Buscar só aqui
              </button>
            </div>
          )}
          {!setor && !ferramenta && (
            <div className="mapa-ficha">
              <p>
                {aoVerLista && achados && <strong>{empresas(achados.total)}</strong>}
                {acao} {!(aoVerLista && achados) && aviso}
              </p>
              {verLista}
            </div>
          )}
        </div>
        <div ref={creditos} className="mapa-creditos" />
      </div>
    </div>
  );
}

/** Legenda recolhida no celular: o título inteiro aparece ao abrir. */
const NOME_CURTO: Record<string, string> = { renda: "Renda", populacao: "Moradores", consumo: "Consumo", oportunidade: "Oportunidade" };

const RAIOS = [0.3, 0.5, 0.8, 1, 1.5, 2, 3, 5, 7, 10, 15, 20, 30, 50];
const maisPerto = (km: number) => RAIOS.reduce((m, r, i) => (Math.abs(r - km) < Math.abs(RAIOS[m]! - km) ? i : m), 0);

function estiloDasAreas(
  pintura: Pintura | null,
  uf: string,
  cidade: number | null,
  escolhido: (m: number, i: number) => boolean,
): EstiloDeArea {
  const cor = (v: number | null, cortes: number[]) => (v === null || !cortes.length ? null : CORES[faixaDe(v, cortes)]!);
  return {
    municipio(p) {
      const m = Number(p.m);
      const daUf = ufDoCodigo(m) === uf;
      const v = pintura?.municipio(m, Number(p.p), Number(p.r)) ?? null;
      return { cor: pintura ? (cor(v, pintura.cortesMunicipio) ?? SEM_DADO) : null, forte: daUf, escolhida: m === cidade };
    },
    setor(p) {
      const [m, i] = [Number(p.m), Number(p.i)];
      const v = pintura?.setor(m, i, Number(p.p), Number(p.r), String(p.c ?? "")) ?? null;
      return { cor: pintura ? cor(v, pintura.cortesSetor) : null, forte: cidade === null || m === cidade, escolhida: escolhido(m, i) };
    },
  };
}

function divisoesDas(c: Cnae): Uint8Array {
  return Uint8Array.from(c.subs, ([codigo]) => Number(codigo.slice(0, 2)));
}

/** Linhas do município em foco: dentro delas vale a busca exata; fora, o filtro pelos atributos do ponto. */
function faixaDeLinhas(foco: EmFoco | null): [number, number] {
  const l = foco?.m.l;
  return l ? [l.l, l.l + l.n.reduce((a, b) => a + b, 0)] : [0, 0];
}

function filtroDoPonto(c: Consulta, subs: Uint8Array, ano: number): (p: PropsDoPonto) => boolean {
  const desde: Record<Consulta["idade"], number> = {
    "": 0, "1m": ano, "3m": ano, "12m": ano - 1, "1a3": ano - 3, "3a5": ano - 5, "5a10": ano - 10, "10mais": 0, "1a5": ano - 5, "5mais": 0,
  };
  const ate: Record<Consulta["idade"], number> = {
    "": 9999, "1m": 9999, "3m": 9999, "12m": 9999, "1a3": ano - 1, "3a5": ano - 3, "5a10": ano - 5, "10mais": ano - 10, "1a5": ano - 1, "5mais": ano - 5,
  };
  const contato = { "": 0, algum: B.telefone | 2, telefone: 1, celular: 1, email: 2 }[c.contato];
  const minA = desde[c.idade] ?? 0;
  const maxA = ate[c.idade] ?? 9999;
  return (p) =>
    Boolean(subs[p.s]) &&
    (!contato || Boolean(p.f & contato)) &&
    (!c.porte.length || c.porte.includes(p.p)) &&
    (!c.site || Boolean(p.f & 4)) &&
    (!c.reputacao || p.f >> 3 > 0) &&
    p.a >= minA &&
    p.a <= maxA;
}

const pontoNaTela = (m: L.Map, { y, x }: { y: number; x: number }) => {
  const p = m.latLngToContainerPoint([y, x]);
  return { x: p.x, y: p.y };
};

/** Onde ficam as empresas achadas; numa busca enorme, uma amostra basta para saber onde há mais. */
function pontosDos(e: Parameters<typeof pontoDe>[0], a: Achados): Ponto[] {
  const pontos: Ponto[] = [];
  for (let k = 0; k < a.total; k += Math.ceil(a.total / 1500)) {
    const p = pontoDe(e, a.grupos[a.g[k]!]!, a.i[k]!);
    if (p) pontos.push(p);
  }
  return pontos;
}

/** Centro que deixa mais pontos à vista no zoom das empresas: entre dois bairros afastados, o meio seria vazio. */
function maisCheio(m: L.Map, pontos: Ponto[]): L.LatLng {
  const { x: w, y: h } = m.getSize();
  const ps = pontos.map((p) => m.project(p, ZOOM_PONTOS));
  let melhor: L.Point[] = [];
  for (const c of ps.length > 1500 ? ps.filter((_, i) => i % Math.ceil(ps.length / 1500) === 0) : ps) {
    const dentro = ps.filter((p) => Math.abs(p.x - c.x) < w * 0.4 && Math.abs(p.y - c.y) < h * 0.35);
    if (dentro.length > melhor.length) melhor = dentro;
  }
  const meio = melhor.reduce((s, p) => s.add(p), L.point(0, 0)).divideBy(melhor.length);
  return m.unproject(meio, ZOOM_PONTOS);
}

/** Uma bolha por grupo. Tocar num grupo aproxima o mapa até ele se abrir. */
function agrupar(m: L.Map, bolhas: Bolha[], passo: Passo, fixas: Array<{ x: number; y: number }> = []): Bolha[] {
  return juntarProximas(bolhas, (b) => pontoNaTela(m, b), (b) => b.nome, { passo, fixas, largura: m.getSize().x }).map(({ g, lugar }) => {
    const maior = { ...g[0]!, lugar };
    if (g.length === 1) return maior;
    return {
      ...maior,
      n: g.reduce((s, b) => s + b.n!, 0),
      nome: `${maior.nome} +${g.length - 1}`,
      tocar: () => m.setView([maior.y, maior.x], Math.min(ZOOM_PONTOS, m.getZoom() + 2)),
    };
  });
}

const escapar = (t: string) => t.replace(/[&<>"]/g, (x) => `&#${x.charCodeAt(0)};`);

/** Cresce com o número de empresas, sem passar do espaço que o agrupamento reserva. */
const ladoDa = (b: Bolha, passo: Passo) => Math.min(passo.x - 4, passo.x - 16 + 2.2 * Math.log10(Math.max(10, b.n ?? 0)));

function marcador(b: Bolha, lado: number): L.Marker {
  const icon = L.divIcon({
    className: `bolha${b.escolhida ? " bolha-escolhida" : ""}${b.vizinho ? " bolha-vizinha" : ""}`,
    iconSize: [lado, lado],
    html: `<b>${b.n === null ? escapar(b.nome) : curto(b.n)}</b>${b.n === null ? "" : ` <span class="nome-${b.lugar ?? "oculto"}" style="max-width:${LARGURA_DO_NOME}px">${escapar(b.nome)}</span>`}`,
  });
  // Começa pelo que está escrito na bolha, para quem navega por voz chamar pelo que vê.
  const nome = b.n === null ? b.nome : `${curto(b.n)} ${b.nome} (empresas)`;
  return L.marker([b.y, b.x], { icon, title: nome, alt: nome, keyboard: true, riseOnHover: true }).on("click", b.tocar).on("add", (e) => {
    (e.target as L.Marker).getElement()?.setAttribute("aria-label", nome);
  });
}
