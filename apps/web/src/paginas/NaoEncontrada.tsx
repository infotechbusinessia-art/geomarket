import { Link } from "react-router-dom";
import { Estado } from "../componentes/ui";

export function NaoEncontrada() {
  return (
    <div className="pagina">
      <h1 className="so-leitor">Página não encontrada</h1>
      <Estado
        icone="buscar"
        titulo="Esta página não existe"
        acao={
          <Link to="/buscar" className="botao">
            Buscar empresas
          </Link>
        }
      >
        O endereço pode ter mudado na nova versão do site.
      </Estado>
    </div>
  );
}
