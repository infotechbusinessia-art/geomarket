import { useEffect, useState } from "react";

export type Recurso<T> = { dados: T | null; erro: boolean; tentarDeNovo: () => void };

/**
 * Resultado de uma função assíncrona. `chave` diz quando refazer; com `null`, nada é pedido.
 * Uma resposta que chega depois de a chave mudar é descartada.
 */
export function useRecurso<T>(chave: string | null, carregar: () => Promise<T>): Recurso<T> {
  const [estado, setEstado] = useState<{ chave: string | null; dados: T | null; erro: boolean }>({
    chave: null,
    dados: null,
    erro: false,
  });
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    if (chave === null) return;
    let ativo = true;
    setEstado((e) => (e.erro ? { ...e, erro: false } : e));
    carregar().then(
      (dados) => ativo && setEstado({ chave, dados, erro: false }),
      (e) => {
        console.error(e);
        if (ativo) setEstado({ chave, dados: null, erro: true });
      },
    );
    return () => {
      ativo = false;
    };
    // A chave resume tudo de que `carregar` depende.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, tentativa]);
  const valeAgora = estado.chave === chave;
  return {
    dados: valeAgora ? estado.dados : null,
    erro: valeAgora && estado.erro,
    tentarDeNovo: () => setTentativa((t) => t + 1),
  };
}
