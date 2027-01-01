import { useState } from "react";
import { Link } from "react-router-dom";
import { AbasDeListas } from "../componentes/AbasDeListas";
import { Icone } from "../componentes/Icone";
import { avisar, Carregando, Estado, Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";
import { buscar, BuscaGrande } from "../lib/busca";
import { escreverConsulta, lerConsulta } from "../lib/consulta";
import { empresas, numero } from "../lib/formato";
import { mesPorExtenso } from "../lib/mercado";
import { brasil } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import "../estilo/conta.css";

type Lista = { id: string; nome: string; consulta: string; total: number; versao: string; criada_em: number };

export function Listas() {
  const [vez, setVez] = useState(0);
  const { dados, erro, tentarDeNovo } = useRecurso(`listas:${vez}`, async () => {
    const [{ listas }, br] = await Promise.all([api<{ listas: Lista[] }>("/v1/listas"), brasil()]);
    return { listas, versao: br.versao };
  });
  return (
    <div className="pagina">
      <h1>Listas</h1>
      <AbasDeListas />
      {erro ? (
        <Falha mensagem="Não foi possível carregar suas buscas." aoTentar={tentarDeNovo} />
      ) : !dados ? (
        <Carregando texto="Carregando buscas salvas" />
      ) : !dados.listas.length ? (
        <Estado
          icone="lista"
          titulo="Nenhuma busca salva"
          acao={
            <Link to="/buscar" className="botao">
              Fazer uma busca
            </Link>
          }
        >
          Salve uma busca para ver, a cada mês, as empresas que abriram na sua região.
        </Estado>
      ) : (
        <>
          <p className="secao-texto">
            A Receita Federal publica uma base nova por mês. A atual é de {mesPorExtenso(dados.versao)}.
          </p>
          <ul className="compras">
            {dados.listas.map((l) => (
              <li key={l.id} className="cartao">
                <h2>
                  <Link to={`/buscar?${l.consulta}`}>{l.nome}</Link>
                </h2>
                <p className="apagado">
                  {empresas(l.total)} quando você salvou, na base de {mesPorExtenso(l.versao)}
                </p>
                <Novas consulta={l.consulta} />
                <button
                  type="button"
                  className="botao botao-texto"
                  aria-label={`Apagar ${l.nome}`}
                  onClick={() =>
                    window.confirm(`Apagar a busca salva “${l.nome}”?`) &&
                    api(`/v1/listas/${l.id}/apagar`, {}).then(
                      () => setVez((v) => v + 1),
                      (e) => avisar(mensagemDe(e)),
                    )
                  }
                >
                  <Icone nome="lixeira" /> Apagar
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const LEVE = 3_000_000;

/** Empresas abertas no último mês dentro da busca salva. */
function Novas({ consulta }: { consulta: string }) {
  const c = { ...lerConsulta(new URLSearchParams(consulta)), idade: "1m" as const };
  const { dados, erro } = useRecurso(`novas:${consulta}`, async () => {
    try {
      return (await buscar(c, LEVE)).total;
    } catch (e) {
      if (e instanceof BuscaGrande) return -1;
      throw e;
    }
  });
  if (erro) return null;
  if (dados === null) return <p className="apagado">Contando as novas…</p>;
  if (dados === 0) return <p>Nenhuma empresa nova neste mês.</p>;
  return (
    <p>
      <Link to={`/buscar?${escreverConsulta(c)}`} className="botao">
        {dados < 0 ? "Ver as abertas no último mês" : `Ver ${numero(dados)} ${dados === 1 ? "aberta" : "abertas"} no último mês`}
      </Link>
    </p>
  );
}
