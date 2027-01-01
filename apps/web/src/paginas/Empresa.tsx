import { Link, useSearchParams } from "react-router-dom";
import { lerQuem, Perfil } from "../componentes/Perfil";
import { Estado } from "../componentes/ui";

/** Perfil em página própria. O endereço usa consulta para continuar sendo servido como arquivo, sem gastar o Worker. */
export function Empresa() {
  const [params] = useSearchParams();
  const quem = lerQuem(params.get("q"));
  return (
    <div className="pagina pagina-perfil">
      <h1 className="so-leitor">Empresa</h1>
      {quem ? (
        <Perfil key={params.get("q")} quem={quem} />
      ) : (
        <Estado icone="buscar" titulo="Nenhuma empresa escolhida">
          Abra uma empresa pela busca.
        </Estado>
      )}
      <p className="acoes">
        <Link to={quem ? `/buscar?uf=${quem.uf}&cidade=${quem.cidade}` : "/buscar"} className="botao botao-claro">
          Buscar empresas
        </Link>
      </p>
    </div>
  );
}
