import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { Carregando, Estado, Falha } from "../componentes/ui";
import { api, mensagemDe, type Compra } from "../lib/api";
import { creditos, dataHora, empresas, numero } from "../lib/formato";

export function Compras() {
  const [params] = useSearchParams();
  const id = params.get("id");
  return (
    <div className="pagina">
      {id ? <Detalhe key={id} id={id} nova={params.get("nova") === "1"} /> : <Lista />}
    </div>
  );
}

function Baixar({ id }: { id: string }) {
  return (
    <div className="baixar">
      <a className="botao" href={`/v1/compras/${id}/arquivo?formato=xlsx`} download>
        <Icone nome="compras" /> Baixar Excel
      </a>
      <a className="botao botao-claro" href={`/v1/compras/${id}/arquivo?formato=csv`} download>
        Baixar CSV
      </a>
    </div>
  );
}

function Lista() {
  const [compras, setCompras] = useState<Compra[] | null>(null);
  const [erro, setErro] = useState("");
  useEffect(() => {
    api<{ compras: Compra[] }>("/v1/compras").then(
      (r) => setCompras(r.compras),
      (e) => setErro(mensagemDe(e)),
    );
  }, []);

  return (
    <>
      <h1>Compras</h1>
      {erro ? (
        <Falha mensagem={erro} />
      ) : !compras ? (
        <Carregando texto="Carregando compras" />
      ) : !compras.length ? (
        <Estado
          icone="compras"
          titulo="Nenhuma compra neste navegador"
          acao={
            <Link to="/buscar" className="botao">
              Buscar empresas
            </Link>
          }
        >
          Depois de comprar, seus arquivos ficam aqui para baixar quando quiser.
        </Estado>
      ) : (
        <>
          <p className="nota">
            Suas compras ficam ligadas a este navegador. Se você limpar os dados dele ou usar outro
            aparelho, não verá esta lista: guarde os arquivos.
          </p>
          <ul className="compras">
            {compras.map((c) => (
              <li key={c.id} className="cartao">
                <h2>
                  <Link to={`/compras?id=${c.id}`}>{empresas(c.qtd)}</Link>
                </h2>
                <p>{c.descricao}</p>
                <p className="apagado">
                  {dataHora(c.criada_em)} · {creditos(c.creditos)}
                </p>
                <Baixar id={c.id} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

type Linha = Array<string | null>;
const [RAZAO, FANTASIA, TELEFONE, EMAIL, ATIVIDADE, ENDERECO, BAIRRO, CIDADE] = [1, 2, 3, 4, 5, 7, 8, 9];
const PRIMEIRAS = 30;

function Detalhe({ id, nova }: { id: string; nova: boolean }) {
  const [dados, setDados] = useState<{
    compra: Compra;
    empresas: Linha[];
    indisponiveis: number;
  } | null>(null);
  const [erro, setErro] = useState("");
  const [todas, setTodas] = useState(false);

  useEffect(() => {
    api<NonNullable<typeof dados>>(`/v1/compras/${encodeURIComponent(id)}`).then(setDados, (e) =>
      setErro(mensagemDe(e)),
    );
  }, [id]);

  if (erro) {
    return (
      <>
        <h1>Compra</h1>
        <Falha mensagem={erro} />
        <Link to="/compras" className="botao botao-claro">
          Ver todas as compras
        </Link>
      </>
    );
  }
  if (!dados) return <Carregando texto="Carregando a compra" linhas={5} />;
  const { compra } = dados;

  return (
    <>
      <header className={nova ? "compra-pronta" : undefined}>
        {nova && (
          <span className="estado-icone">
            <Icone nome="certo" tamanho={26} />
          </span>
        )}
        <h1>{nova ? "Compra feita. Seu arquivo está pronto" : empresas(compra.qtd)}</h1>
        <p>
          {nova && `${empresas(compra.qtd)} · `}
          {creditos(compra.creditos)} · {dataHora(compra.criada_em)}
        </p>
        <Baixar id={id} />
      </header>
      {dados.indisponiveis > 0 && (
        <p className="nota nota-atencao">
          {empresas(dados.indisponiveis)} {dados.indisponiveis === 1 ? "saiu" : "saíram"} da base
          depois da compra e não {dados.indisponiveis === 1 ? "aparece" : "aparecem"} mais no arquivo.
        </p>
      )}
      <h2>Empresas compradas</h2>
      <ul className="entregues">
        {dados.empresas.slice(0, todas ? undefined : PRIMEIRAS).map((e) => (
          <li key={`${e[0]}${e[ENDERECO]}`}>
            <h3>{e[FANTASIA] || e[RAZAO]}</h3>
            {e[FANTASIA] && <p>{e[RAZAO]}</p>}
            <p className="apagado">
              {e[0]} · {e[ATIVIDADE]}
            </p>
            <p className="apagado">
              {[e[ENDERECO], e[BAIRRO], e[CIDADE]].filter(Boolean).join(", ")}
            </p>
            <p className="contatos">
              {e[TELEFONE] && (
                <a href={`tel:+55${e[TELEFONE].replace(/\D/g, "")}`}>
                  <Icone nome="telefone" tamanho={18} /> {e[TELEFONE]}
                </a>
              )}
              {e[EMAIL] && (
                <a href={`mailto:${e[EMAIL]}`}>
                  <Icone nome="email" tamanho={18} /> {e[EMAIL]}
                </a>
              )}
              {!e[TELEFONE] && !e[EMAIL] && <span>Sem contato informado</span>}
            </p>
          </li>
        ))}
      </ul>
      {!todas && dados.empresas.length > PRIMEIRAS && (
        <button type="button" className="botao botao-claro" onClick={() => setTodas(true)}>
          Mostrar as outras {numero(dados.empresas.length - PRIMEIRAS)}
        </button>
      )}
      <p className="acoes">
        <Link to="/compras" className="botao botao-claro">
          Todas as compras
        </Link>
        <Link to="/buscar" className="botao botao-claro">
          Nova busca
        </Link>
      </p>
    </>
  );
}
