import { Link } from "react-router-dom";
import { DUVIDAS } from "../lib/duvidas";

export function Ajuda() {
  return (
    <div className="pagina texto">
      <h1>Ajuda</h1>
      <p className="secao-texto">
        Não achou aqui? Pergunte ao <Link to="/consultor">consultor</Link>, que responde na hora com os números da base.
      </p>
      <div className="duvidas">
        {DUVIDAS.map((d) => (
          <details key={d.pergunta} className="cartao">
            <summary>{d.pergunta}</summary>
            <p>{d.resposta}</p>
            <Link to={d.acao.href}>{d.acao.rotulo}</Link>
          </details>
        ))}
      </div>
    </div>
  );
}
