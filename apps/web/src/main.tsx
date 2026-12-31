import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "@fontsource-variable/figtree/wght.css";
import "./estilo.css";
import { definirExemplo, type Exemplo } from "./lib/exemplo";

// O build deixa o exemplo da página inicial junto do HTML: ele aparece igual antes e depois do JavaScript.
const guardado = document.getElementById("exemplo")?.textContent;
if (guardado) definirExemplo(JSON.parse(guardado) as Exemplo);

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
