import { useEffect, useRef } from "react";

type Turnstile = { render: (onde: HTMLElement, o: Record<string, unknown>) => string; remove: (id: string) => void };
const janela = () => window as unknown as { turnstile?: Turnstile };

/** Confirmação de que há uma pessoa. Só aparece quando o Turnstile está configurado no servidor. */
export function Pessoa({ chave, aoConfirmar }: { chave: string | null | undefined; aoConfirmar: (resposta: string) => void }) {
  const caixa = useRef<HTMLDivElement>(null);
  const avisar = useRef(aoConfirmar);
  avisar.current = aoConfirmar;
  useEffect(() => {
    if (!chave) return;
    let id: string | undefined;
    const montar = () => {
      id = janela().turnstile?.render(caixa.current!, { sitekey: chave, language: "pt-br", callback: (r: string) => avisar.current(r) });
    };
    const s = document.createElement("script");
    if (janela().turnstile) montar();
    else {
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.onload = montar;
      document.head.append(s);
    }
    return () => {
      s.onload = null;
      if (id) janela().turnstile?.remove(id);
    };
  }, [chave]);
  return chave ? <div ref={caixa} /> : null;
}
