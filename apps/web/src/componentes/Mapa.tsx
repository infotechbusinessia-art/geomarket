import { cidadesPorSetor, type Contagens } from "@infotech/core";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Mapa as DadosMapa } from "../lib/dados";
import { numero } from "../lib/formato";
import { Icone } from "./Icone";

const FAIXAS = [1, 2, 5, 10, 25];
const ZOOM_MAX = 14;
const ALCANCE_DO_TOQUE = 26;
const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

function faixa(n: number): number {
  return FAIXAS.filter((minimo) => n >= minimo).length;
}

type Visao = { zoom: number; x: number; y: number };

const Contornos = memo(function Contornos({
  mapa,
  quantidades,
}: {
  mapa: DadosMapa;
  quantidades: Map<string, number>;
}) {
  return (
    <>
      {mapa.municipios.map(([codigo, nome, , , d]) => (
        <path
          key={codigo}
          d={d}
          data-codigo={codigo}
          data-nome={nome}
          className={`faixa-${faixa(quantidades.get(String(codigo)) ?? 0)}`}
        />
      ))}
    </>
  );
});

/** Mapa de SP: arrasta com um dedo, aproxima com dois e escolhe a cidade com um toque. */
export function Mapa({
  mapa,
  contagens,
  setor,
  cidade,
  aoEscolher,
}: {
  mapa: DadosMapa;
  contagens: Contagens;
  setor: string | null;
  cidade: string | null;
  aoEscolher: (codigo: string, nome: string) => void;
}) {
  const caixa = useRef<HTMLDivElement>(null);
  const [tamanho, setTamanho] = useState({ l: 0, a: 0 });
  const [visao, setVisao] = useState<Visao>({ zoom: 1, x: mapa.largura / 2, y: mapa.altura / 2 });
  const dedos = useRef(new Map<number, { x: number; y: number }>());
  const arrasto = useRef(0);

  const quantidades = useMemo(
    () => new Map(cidadesPorSetor(contagens, setor).map((p) => [p.codigo, p.pj])),
    [contagens, setor],
  );
  const comEmpresas = useMemo(
    () =>
      mapa.municipios
        .map(([codigo, nome, x, y]) => ({
          codigo: String(codigo),
          nome,
          x,
          y,
          n: quantidades.get(String(codigo)) ?? 0,
        }))
        .filter((m) => m.n > 0)
        .sort((a, b) => b.n - a.n),
    [mapa, quantidades],
  );

  useLayout(() => {
    const el = caixa.current!;
    const medir = () => setTamanho({ l: el.clientWidth, a: el.clientHeight });
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    return () => observador.disconnect();
  }, []);

  const base = Math.min(tamanho.l / mapa.largura, tamanho.a / mapa.altura) || 0;
  const escala = base * visao.zoom;
  const dx = tamanho.l / 2 - visao.x * escala;
  const dy = tamanho.a / 2 - visao.y * escala;

  /** Muda o zoom mantendo parado o ponto da tela (px, py). */
  const aproximar = (fator: number, px = tamanho.l / 2, py = tamanho.a / 2, mx = 0, my = 0) =>
    setVisao((v) => {
      const zoom = Math.min(ZOOM_MAX, Math.max(1, v.zoom * fator));
      const antes = base * v.zoom;
      const depois = base * zoom;
      const ancoraX = v.x + (px - mx - tamanho.l / 2) / antes;
      const ancoraY = v.y + (py - my - tamanho.a / 2) / antes;
      return {
        zoom,
        x: limitar(ancoraX - (px - tamanho.l / 2) / depois, mapa.largura),
        y: limitar(ancoraY - (py - tamanho.a / 2) / depois, mapa.altura),
      };
    });

  // Cidade escolhida na lista também aparece centralizada no mapa.
  useEffect(() => {
    const m = cidade && mapa.municipios.find(([codigo]) => String(codigo) === cidade);
    if (m) setVisao((v) => ({ zoom: Math.max(v.zoom, 4), x: m[2], y: m[3] }));
  }, [cidade, mapa]);

  // React registra "wheel" como passivo, e sem preventDefault a página inteira daria zoom.
  const zoomAtual = useRef(aproximar);
  zoomAtual.current = aproximar;
  useEffect(() => {
    const el = caixa.current!;
    const rolar = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAtual.current(Math.exp(-e.deltaY / 200), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", rolar, { passive: false });
    return () => el.removeEventListener("wheel", rolar);
  }, []);

  const mover = (e: React.PointerEvent) => {
    const dedo = dedos.current.get(e.pointerId);
    if (!dedo) return;
    const r = caixa.current!.getBoundingClientRect();
    const outro = [...dedos.current].find(([id]) => id !== e.pointerId)?.[1];
    const mx = e.clientX - dedo.x;
    const my = e.clientY - dedo.y;
    arrasto.current += Math.hypot(mx, my);
    if (outro) {
      const antes = Math.hypot(dedo.x - outro.x, dedo.y - outro.y) || 1;
      const agora = Math.hypot(e.clientX - outro.x, e.clientY - outro.y);
      aproximar(
        agora / antes,
        (e.clientX + outro.x) / 2 - r.left,
        (e.clientY + outro.y) / 2 - r.top,
        mx / 2,
        my / 2,
      );
    } else {
      aproximar(1, e.clientX - r.left, e.clientY - r.top, mx, my);
    }
    dedo.x = e.clientX;
    dedo.y = e.clientY;
  };

  const soltar = (e: React.PointerEvent) => {
    const toque = dedos.current.size === 1 && arrasto.current < 10 && e.type === "pointerup";
    dedos.current.delete(e.pointerId);
    if (!toque) return;

    const r = caixa.current!.getBoundingClientRect();
    const x = (e.clientX - r.left - dx) / escala;
    const y = (e.clientY - r.top - dy) / escala;
    const alvo = document
      .elementsFromPoint(e.clientX, e.clientY)
      .find((el) => el instanceof SVGPathElement && el.dataset.codigo) as SVGPathElement | undefined;
    const { codigo, nome } = alvo?.dataset ?? {};
    if (codigo && nome && quantidades.get(codigo)) return aoEscolher(codigo, nome);

    // Municípios são menores que um dedo: vale a cidade com empresas mais próxima do toque.
    const perto = comEmpresas
      .map((m) => ({ m, distancia: Math.hypot(m.x - x, m.y - y) * escala }))
      .sort((a, b) => a.distancia - b.distancia)[0];
    if (perto && perto.distancia <= ALCANCE_DO_TOQUE) aoEscolher(perto.m.codigo, perto.m.nome);
    else if (codigo && nome) aoEscolher(codigo, nome);
  };

  const nomes = useMemo(() => {
    const postos: Array<{ codigo: string; nome: string; n: number; x: number; y: number }> = [];
    if (!escala) return postos;
    const ordem = [
      ...comEmpresas.filter((m) => m.codigo === cidade),
      ...comEmpresas.filter((m) => m.codigo !== cidade),
    ];
    for (const m of ordem) {
      const x = m.x * escala + dx;
      const y = m.y * escala + dy;
      const meia = m.nome.length * 3.4 + 6;
      if (x < meia || x > tamanho.l - meia || y < 22 || y > tamanho.a - 14) continue;
      const livre = postos.every(
        (p) => Math.abs(p.x - x) > meia + p.nome.length * 3.4 + 6 || Math.abs(p.y - y) > 28,
      );
      if (livre) postos.push({ codigo: m.codigo, nome: m.nome, n: m.n, x, y });
      if (postos.length >= 16) break;
    }
    return postos;
  }, [comEmpresas, cidade, escala, dx, dy, tamanho]);

  const escolhida = cidade ? mapa.municipios.find(([codigo]) => String(codigo) === cidade) : null;

  return (
    <div className="mapa">
      <div
        ref={caixa}
        className="mapa-area"
        // Com o estado inteiro à vista, deslizar o dedo rola a página em vez de prender nela.
        style={{ touchAction: visao.zoom > 1 ? "none" : "pan-y" }}
        onPointerDown={(e) => {
          if (dedos.current.size === 0) arrasto.current = 0;
          dedos.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={mover}
        onPointerUp={soltar}
        onPointerCancel={soltar}
      >
        <svg
          width={tamanho.l}
          height={tamanho.a}
          role="img"
          aria-label="Mapa de São Paulo com a quantidade de empresas por cidade. A mesma informação está na lista de cidades."
        >
          <g transform={`translate(${dx} ${dy}) scale(${escala})`}>
            <Contornos mapa={mapa} quantidades={quantidades} />
            {escolhida && <path d={escolhida[4]} className="mapa-escolhida" />}
          </g>
          {nomes.map((p) => (
            <g key={p.codigo} transform={`translate(${p.x} ${p.y})`} className="mapa-nome">
              <text y="-3">{p.nome}</text>
              <text y="10" className="mapa-numero">
                {numero(p.n)}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <div className="mapa-botoes">
        <button type="button" className="botao-icone" aria-label="Aproximar" onClick={() => aproximar(1.8)}>
          <Icone nome="mais" />
        </button>
        <button type="button" className="botao-icone" aria-label="Afastar" onClick={() => aproximar(1 / 1.8)}>
          <Icone nome="menos" />
        </button>
        <button
          type="button"
          className="botao-icone"
          aria-label="Ver o estado inteiro"
          onClick={() => setVisao({ zoom: 1, x: mapa.largura / 2, y: mapa.altura / 2 })}
        >
          <Icone nome="centro" />
        </button>
      </div>
      <Legenda />
    </div>
  );
}

export function Legenda() {
  return (
    <ul className="mapa-legenda" aria-label="Empresas por cidade">
      {[0, ...FAIXAS].map((minimo, i) => (
        <li key={minimo}>
          <i className={`faixa-${i}`} />
          {i === 0 ? "0" : FAIXAS[i] ? (FAIXAS[i]! - 1 === minimo ? minimo : `${minimo}–${FAIXAS[i]! - 1}`) : `${minimo}+`}
        </li>
      ))}
    </ul>
  );
}

function limitar(v: number, maximo: number): number {
  return Math.min(maximo, Math.max(0, v));
}
