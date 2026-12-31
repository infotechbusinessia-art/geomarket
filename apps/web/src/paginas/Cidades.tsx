import { cidadesPorSetor, normalizar, type Contagens } from "@infotech/core";
import { useState } from "react";
import { Carregando, Falha } from "../componentes/ui";
import { contagens } from "../lib/dados";
import { empresas, numero } from "../lib/formato";

export function Cidades() {
  const { dados, erro, tentarDeNovo } = contagens.usar();
  return (
    <div className="pagina">
      <h1>Empresas por cidade</h1>
      <p className="secao-texto">
        Quantas empresas há na amostra em cada cidade de São Paulo. Abra uma cidade para ver setores e
        bairros.
      </p>
      {erro ? (
        <Falha mensagem="Não foi possível carregar as cidades." aoTentar={tentarDeNovo} />
      ) : dados ? (
        <Lista dados={dados} />
      ) : (
        <Carregando texto="Carregando cidades" linhas={6} />
      )}
    </div>
  );
}

function Lista({ dados }: { dados: Contagens }) {
  const [texto, setTexto] = useState("");
  const termo = normalizar(texto);
  const cidades = cidadesPorSetor(dados).filter(
    (c) => c.pj > 0 && (!termo || normalizar(c.nome).includes(termo)),
  );
  return (
    <>
      <input
        className="campo"
        type="search"
        placeholder="Procurar cidade"
        aria-label="Procurar cidade"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      <ul className="cidades">
        {cidades.map((c) => (
          <li key={c.codigo}>
            <a href={`/cidades/${dados.cidades[c.codigo]![1]}`} aria-label={`${c.nome}: ${empresas(c.pj)}`}>
              {c.nome}
              <small>{numero(c.pj)}</small>
            </a>
          </li>
        ))}
      </ul>
      {!cidades.length && <p className="apagado">Nenhuma cidade da amostra tem esse nome.</p>}
    </>
  );
}
