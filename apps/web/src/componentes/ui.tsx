import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icone, type NomeIcone } from "./Icone";

export function Carregando({ texto = "Carregando…", linhas = 3 }: { texto?: string; linhas?: number }) {
  return (
    <div className="carregando" role="status">
      <span className="so-leitor">{texto}</span>
      {Array.from({ length: linhas }, (_, i) => (
        <div key={i} className="osso" />
      ))}
    </div>
  );
}

export function Estado({
  icone,
  titulo,
  children,
  acao,
}: {
  icone: NomeIcone;
  titulo: string;
  children?: ReactNode;
  acao?: ReactNode;
}) {
  return (
    <div className="estado">
      <span className="estado-icone">
        <Icone nome={icone} tamanho={26} />
      </span>
      <h2>{titulo}</h2>
      {children && <p>{children}</p>}
      {acao}
    </div>
  );
}

export function Falha({ mensagem, aoTentar }: { mensagem: string; aoTentar?: () => void }) {
  return (
    <div className="nota nota-erro" role="alert">
      <Icone nome="alerta" />
      <div>
        <p>{mensagem}</p>
        {aoTentar && (
          <button type="button" className="botao botao-claro" onClick={aoTentar}>
            Tentar de novo
          </button>
        )}
      </div>
    </div>
  );
}

export function Dialogo({
  aberto,
  titulo,
  aoFechar,
  children,
}: {
  aberto: boolean;
  titulo: string;
  aoFechar: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (aberto && !d.open) d.showModal();
    if (!aberto && d.open) d.close();
  }, [aberto]);

  return (
    <dialog
      ref={ref}
      className="dialogo"
      aria-label={titulo}
      onClose={aoFechar}
      onClick={(e) => e.target === ref.current && ref.current.close()}
    >
      {aberto && (
        <div className="dialogo-corpo">
          <header className="dialogo-topo">
            <h2>{titulo}</h2>
            <button type="button" className="botao-icone" aria-label="Fechar" onClick={aoFechar}>
              <Icone nome="fechar" />
            </button>
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}

let mostrar: (texto: string) => void = () => {};
/** Confirmação curta no rodapé da tela. */
export const avisar = (texto: string) => mostrar(texto);

export function Avisos() {
  const [aviso, setAviso] = useState<{ texto: string; n: number } | null>(null);
  useEffect(() => {
    mostrar = (texto) => setAviso((a) => ({ texto, n: (a?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 5000);
    return () => clearTimeout(t);
  }, [aviso]);
  return (
    <div className="avisos" role="status">
      {aviso && (
        <p key={aviso.n} className="aviso">
          {aviso.texto}
        </p>
      )}
    </div>
  );
}
