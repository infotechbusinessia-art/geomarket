import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "@fontsource-variable/figtree/wght.css";
import "./estilo.css";
import { contagens } from "./lib/dados";

const raiz = document.getElementById("root")!;

// A página já chega com conteúdo pronto. Esperar os dados evita trocá-lo por "carregando".
const prontos = raiz.hasChildNodes()
  ? Promise.race([contagens.carregar(), new Promise((r) => setTimeout(r, 3000))])
  : Promise.resolve();

void prontos
  .catch(() => {})
  .then(() =>
    createRoot(raiz).render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    ),
  );
