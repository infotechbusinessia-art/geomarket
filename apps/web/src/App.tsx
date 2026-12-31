import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./componentes/Layout";
import { Carregando } from "./componentes/ui";
import { ProvedorConta } from "./lib/conta";
import { Buscar } from "./paginas/Buscar";
import { Carrinho } from "./paginas/Carrinho";
import { Cidades } from "./paginas/Cidades";
import { Compras } from "./paginas/Compras";
import { Consultor } from "./paginas/Consultor";
import { Creditos } from "./paginas/Creditos";
import { Inicio } from "./paginas/Inicio";
import { MinhaBase } from "./paginas/MinhaBase";
import { NaoEncontrada } from "./paginas/NaoEncontrada";
import { Privacidade } from "./paginas/Privacidade";

const Admin = lazy(() => import("./paginas/Admin").then((m) => ({ default: m.Admin })));

export const espera = (
  <div className="pagina">
    <Carregando linhas={5} />
  </div>
);

export function App() {
  return (
    <ProvedorConta>
      <Layout>
        <Suspense fallback={espera}>
          <Routes>
            <Route path="/" element={<Inicio />} />
            <Route path="/buscar" element={<Buscar />} />
            <Route path="/minha-base" element={<MinhaBase />} />
            <Route path="/carrinho" element={<Carrinho />} />
            <Route path="/creditos" element={<Creditos />} />
            <Route path="/compras" element={<Compras />} />
            <Route path="/consultor" element={<Consultor />} />
            <Route path="/privacidade" element={<Privacidade />} />
            <Route path="/cidades" element={<Cidades />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="/index.html" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NaoEncontrada />} />
          </Routes>
        </Suspense>
      </Layout>
    </ProvedorConta>
  );
}
