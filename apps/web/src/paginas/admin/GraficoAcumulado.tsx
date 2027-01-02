import { numero } from "../../lib/formato";
import { diaCurto, topoDoEixo } from "../../lib/robos";

/**
 * Linha do acumulado por dia, em SVG. Cada gráfico tem uma série só e a própria escala: sites, cardápios e notas
 * costumam andar juntos e ficariam um por cima do outro num gráfico único.
 */
export function GraficoAcumulado({
  nome,
  pontos,
  escolhido,
  aoEscolher,
}: {
  nome: string;
  pontos: Array<{ dia: string; valor: number }>;
  /** Posição do dia apontado, igual em todos os gráficos; null mostra o último. */
  escolhido: number | null;
  aoEscolher: (i: number | null) => void;
}) {
  const ultimo = pontos.length - 1;
  const i = Math.min(escolhido ?? ultimo, ultimo);
  const topo = topoDoEixo(Math.max(...pontos.map((p) => p.valor)));
  const x = (k: number) => (ultimo ? (100 * k) / ultimo : 100);
  const y = (v: number) => 100 - (100 * v) / topo;
  const linha = pontos.map((p, k) => `${k ? "L" : "M"}${x(k).toFixed(2)} ${y(p.valor).toFixed(2)}`).join("");
  const apontar = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    aoEscolher(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * ultimo));
  };
  const primeiro = pontos[0]!;
  const fim = pontos[ultimo]!;
  return (
    <figure className="evo-grafico">
      <figcaption>
        <span>{nome}</span>
        <strong>{numero(pontos[i]!.valor)}</strong>
        <small>{escolhido === null ? "até hoje" : `até ${diaCurto(pontos[i]!.dia)}`}</small>
      </figcaption>
      <div className="evo-plano">
        <div className="evo-eixo-y" aria-hidden="true">
          <span>{numero(topo)}</span>
          <span>{numero(topo / 2)}</span>
          <span>0</span>
        </div>
        <div
          className="evo-area"
          role="img"
          aria-label={`${nome}, acumulado por dia: ${numero(primeiro.valor)} em ${diaCurto(primeiro.dia)} e ${numero(fim.valor)} em ${diaCurto(fim.dia)}`}
          onPointerMove={apontar}
          onPointerDown={apontar}
          onPointerLeave={() => aoEscolher(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0, 50, 100].map((v) => (
              <line key={v} className="evo-grade" x1="0" x2="100" y1={v} y2={v} />
            ))}
            {ultimo > 0 && (
              <>
                <path className="evo-preenchido" d={`${linha}L100 100L0 100Z`} />
                <path className="evo-linha" d={linha} />
              </>
            )}
            {escolhido !== null && <line className="evo-mira" x1={x(i)} x2={x(i)} y1="0" y2="100" />}
          </svg>
          <i className="evo-ponto" style={{ left: `${x(i)}%`, top: `${y(pontos[i]!.valor)}%` }} />
        </div>
      </div>
      <p className="eixo evo-eixo-x" aria-hidden="true">
        <span>{ultimo > 0 ? diaCurto(primeiro.dia) : ""}</span>
        <span>{diaCurto(fim.dia)}</span>
      </p>
    </figure>
  );
}
