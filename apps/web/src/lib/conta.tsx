import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";

type Conta = { saldo: number | null; definirSaldo: (n: number) => void; atualizar: () => void };

const Contexto = createContext<Conta>({ saldo: null, definirSaldo() {}, atualizar() {} });

export function ProvedorConta({ children }: { children: ReactNode }) {
  const [saldo, definirSaldo] = useState<number | null>(null);
  const atualizar = useCallback(() => {
    api<{ saldo: number }>("/v1/carteira").then(
      (r) => definirSaldo(r.saldo),
      () => {},
    );
  }, []);
  useEffect(atualizar, [atualizar]);
  return <Contexto.Provider value={{ saldo, definirSaldo, atualizar }}>{children}</Contexto.Provider>;
}

export const useConta = () => useContext(Contexto);
