import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";

type Conta = { saldo: number | null; /** Admin logado neste navegador, segundo o servidor. Só muda a tela; quem decide é a API. */ admin: boolean; definirSaldo: (n: number) => void; atualizar: () => void };

const Contexto = createContext<Conta>({ saldo: null, admin: false, definirSaldo() {}, atualizar() {} });

export function ProvedorConta({ children }: { children: ReactNode }) {
  const [saldo, definirSaldo] = useState<number | null>(null);
  const [admin, setAdmin] = useState(false);
  const atualizar = useCallback(() => {
    api<{ saldo: number; admin?: boolean }>("/api/v1/carteira").then(
      (r) => {
        definirSaldo(r.saldo);
        setAdmin(Boolean(r.admin));
      },
      () => {},
    );
  }, []);
  useEffect(atualizar, [atualizar]);
  return <Contexto.Provider value={{ saldo, admin, definirSaldo, atualizar }}>{children}</Contexto.Provider>;
}

export const useConta = () => useContext(Contexto);
