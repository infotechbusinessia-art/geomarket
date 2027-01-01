import type { ReactNode } from "react";

/** Endereço vindo de site de terceiros: só vira link se for http ou https. */
export function LinkPublico({ url, children }: { url: string; children?: ReactNode }) {
  if (!/^https?:\/\//i.test(url)) return <>{children ?? url}</>;
  return (
    <a href={url} target="_blank" rel="noreferrer noopener nofollow">
      {children ?? url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
    </a>
  );
}

export const pct = (parte: number, todo: number) => (todo ? `${((100 * parte) / todo).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "-");

export function Barra({ pct: n, alerta = false }: { pct: number; alerta?: boolean }) {
  return (
    <span className={`barra${alerta ? " barra-alerta" : ""}`} aria-hidden="true">
      <i style={{ width: `${Math.min(100, n)}%` }} />
    </span>
  );
}

export const FRENTES = [
  ["A", "Regularidade"],
  ["B", "Site e redes"],
  ["C", "Cardápio e tipo"],
  ["D", "Reputação"],
] as const;
export const cnpjFormatado = (c: string) => `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
