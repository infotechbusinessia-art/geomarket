import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const MARGEM = 6;
/** Os navegadores limitam a altura de um elemento: além disto, a tela pede para refinar. */
export const MAX_NA_LISTA = 100_000;

/**
 * Lista longa que rola com a página e só desenha o que está à vista. Cada linha tem altura fixa, em rem, para
 * acompanhar o tamanho de letra escolhido no navegador. As setas andam entre as linhas.
 */
export function ListaVirtual({
  total,
  altura,
  rotulo,
  desenhar,
  aoFaixa,
}: {
  total: number;
  altura: number;
  rotulo: string;
  /** Precisa devolver um `li` com `data-k` e, dentro, um elemento com `data-foco`. */
  desenhar: (k: number, topo: number, altura: number, de: number) => ReactNode;
  /** Avisa quais posições estão desenhadas (as que estão à vista, com uma margem). */
  aoFaixa?: (de: number, ate: number) => void;
}) {
  const lista = useRef<HTMLUListElement>(null);
  const [faixa, setFaixa] = useState<[number, number]>([0, 12]);
  const [px, setPx] = useState(altura * 16);
  const focar = useRef<number | null>(null);
  const n = Math.min(total, MAX_NA_LISTA);
  useEffect(() => {
    aoFaixa?.(faixa[0], Math.min(n, faixa[1]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [faixa, n]);

  useEffect(() => {
    let quadro = 0;
    const medir = () => {
      quadro = 0;
      const ul = lista.current;
      if (!ul) return;
      const linha = altura * parseFloat(getComputedStyle(document.documentElement).fontSize);
      setPx(linha);
      const topo = ul.getBoundingClientRect().top;
      const de = Math.min(n, Math.max(0, Math.floor(-topo / linha) - MARGEM));
      const ate = Math.min(n, Math.max(0, Math.ceil((window.innerHeight - topo) / linha)) + MARGEM);
      setFaixa((f) => (f[0] === de && f[1] === ate ? f : [de, ate]));
    };
    const agendar = () => {
      quadro ||= requestAnimationFrame(medir);
    };
    medir();
    window.addEventListener("scroll", agendar, { passive: true });
    window.addEventListener("resize", agendar);
    const tamanho = new ResizeObserver(agendar);
    tamanho.observe(document.body);
    return () => {
      cancelAnimationFrame(quadro);
      window.removeEventListener("scroll", agendar);
      window.removeEventListener("resize", agendar);
      tamanho.disconnect();
    };
  }, [n, altura]);

  const alvo = (k: number) => lista.current?.querySelector<HTMLElement>(`[data-k="${k}"] [data-foco]`);
  useLayoutEffect(() => {
    if (focar.current === null) return;
    const el = alvo(focar.current);
    if (el) {
      focar.current = null;
      el.focus({ preventScroll: true });
    }
  });

  const irPara = (k: number) => {
    const ul = lista.current!;
    const y = ul.getBoundingClientRect().top + k * px;
    // Mantém a linha entre o que fica preso no topo e a barra de baixo.
    if (y < 160) window.scrollBy(0, y - 160);
    else if (y + px > window.innerHeight - 160) window.scrollBy(0, y + px - window.innerHeight + 160);
    const el = alvo(k);
    if (el) el.focus({ preventScroll: true });
    else focar.current = k;
  };

  return (
    <ul
      ref={lista}
      className="lista-virtual"
      aria-label={rotulo}
      style={{ height: n * px }}
      onKeyDown={(e) => {
        const passo = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
        if (!passo) return;
        const li = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
        if (!li) return;
        e.preventDefault();
        irPara(Math.min(n - 1, Math.max(0, Number(li.dataset.k) + passo)));
      }}
    >
      {Array.from({ length: Math.max(0, Math.min(n, faixa[1]) - faixa[0]) }, (_, x) => {
        const k = faixa[0] + x;
        return desenhar(k, k * px, px, n);
      })}
    </ul>
  );
}
