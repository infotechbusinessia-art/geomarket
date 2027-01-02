import { createElement, lazy, useState, type ComponentType } from "react";

type Pagina = ComponentType & { carregar: () => Promise<void> };

/**
 * Página baixada só quando é aberta. Depois de baixada, desenha na hora, sem passar pela tela de espera:
 * `main.tsx` carrega a do endereço atual antes do primeiro desenho.
 */
function sobDemanda(buscar: () => Promise<ComponentType>): Pagina {
  let pronta: ComponentType | null = null;
  let pedido: Promise<void> | null = null;
  const carregar = () =>
    (pedido ??= buscar().then(
      (c) => void (pronta = c),
      (e) => {
        pedido = null;
        throw e;
      },
    ));
  const Espera = lazy(() => carregar().then(() => ({ default: pronta! })));
  // A escolha vale enquanto a página estiver aberta: trocar no meio perderia o que a pessoa já fez nela.
  const Tela = () => createElement(useState<ComponentType>(() => pronta ?? Espera)[0]);
  return Object.assign(Tela, { carregar });
}

export const PAGINAS: Record<string, Pagina> = {
  "/buscar": sobDemanda(() => import("./paginas/Buscar").then((m) => m.Buscar)),
  "/empresa": sobDemanda(() => import("./paginas/Empresa").then((m) => m.Empresa)),
  "/minha-base": sobDemanda(() => import("./paginas/MinhaBase").then((m) => m.MinhaBase)),
  "/carrinho": sobDemanda(() => import("./paginas/Carrinho").then((m) => m.Carrinho)),
  "/creditos": sobDemanda(() => import("./paginas/Creditos").then((m) => m.Creditos)),
  "/compras": sobDemanda(() => import("./paginas/Compras").then((m) => m.Compras)),
  "/listas": sobDemanda(() => import("./paginas/Listas").then((m) => m.Listas)),
  "/consultor": sobDemanda(() => import("./paginas/Consultor").then((m) => m.Consultor)),
  "/conta": sobDemanda(() => import("./paginas/Conta").then((m) => m.Conta)),
  "/ajuda": sobDemanda(() => import("./paginas/Ajuda").then((m) => m.Ajuda)),
  "/termos": sobDemanda(() => import("./paginas/Termos").then((m) => m.Termos)),
  "/privacidade": sobDemanda(() => import("./paginas/Privacidade").then((m) => m.Privacidade)),
  "/robo": sobDemanda(() => import("./paginas/Robo").then((m) => m.Robo)),
  "/admin": sobDemanda(() => import("./paginas/Admin").then((m) => m.Admin)),
};
