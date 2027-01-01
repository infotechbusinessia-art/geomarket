import { NavLink } from "react-router-dom";

/** Buscas salvas e compras são a mesma tarefa: cuidar do que já foi escolhido. */
export const AbasDeListas = () => (
  <nav className="abas" aria-label="Listas">
    <NavLink to="/listas">Buscas salvas</NavLink>
    <NavLink to="/compras">Compras</NavLink>
  </nav>
);
