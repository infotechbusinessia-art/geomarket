import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "@fontsource-variable/figtree/wght.css";
import "./estilo/principal.css";
import { definirExemplo, type Exemplo } from "./lib/exemplo";
import { PAGINAS } from "./paginas";

// O build deixa o exemplo da página inicial junto do HTML: ele aparece igual antes e depois do JavaScript.
const guardado = document.getElementById("exemplo")?.textContent;
if (guardado) definirExemplo(JSON.parse(guardado) as Exemplo);

const abrir = () =>
  createRoot(document.getElementById("root")!).render(
    <BrowserRouter>
      <App />
    </BrowserRouter>,
  );

// Com a tela deste endereço já baixada, o HTML pronto dá lugar a ela sem piscar. Se falhar, o App avisa.
const tela = PAGINAS[window.location.pathname.replace(/(\.html|\/)$/, "")];
if (tela) tela.carregar().then(abrir, abrir);
else abrir();
