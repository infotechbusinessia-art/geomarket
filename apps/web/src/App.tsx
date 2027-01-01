import { Component, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./componentes/Layout";
import { Carregando, Falha } from "./componentes/ui";
import { ProvedorConta } from "./lib/conta";
import { PAGINAS } from "./paginas";
import { Inicio } from "./paginas/Inicio";
import { NaoEncontrada } from "./paginas/NaoEncontrada";

export const espera = (
  <div className="pagina">
    <Carregando linhas={5} />
  </div>
);

/** Uma versão nova no ar apaga os arquivos da antiga: quem está com a página aberta precisa recarregar. */
class SeFalhar extends Component<{ children: ReactNode }, { falhou: boolean }> {
  state = { falhou: false };
  static getDerivedStateFromError = () => ({ falhou: true });
  render() {
    if (!this.state.falhou) return this.props.children;
    return (
      <div className="pagina">
        <h1>Não foi possível abrir esta tela</h1>
        <Falha mensagem="Pode ser a conexão, ou uma versão nova do site que acabou de entrar no ar." aoTentar={() => window.location.reload()} />
      </div>
    );
  }
}

export function App() {
  return (
    <ProvedorConta>
      <Layout>
        <SeFalhar>
          <Suspense fallback={espera}>
            <Routes>
              <Route path="/" element={<Inicio />} />
              {Object.entries(PAGINAS).map(([caminho, Pagina]) => (
                <Route key={caminho} path={caminho} element={<Pagina />} />
              ))}
              <Route path="/index.html" element={<Navigate to="/" replace />} />
              <Route path="*" element={<NaoEncontrada />} />
            </Routes>
          </Suspense>
        </SeFalhar>
      </Layout>
    </ProvedorConta>
  );
}
