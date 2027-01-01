import type { Celula } from "@infotech/core";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { avisar, Carregando, Estado, Falha } from "../componentes/ui";
import { useAcesso } from "../lib/acesso";
import { api, mensagemDe, type Compra } from "../lib/api";
import { entregar, primeiraParte, salvar } from "../lib/baixar";
import { creditos, dataHora, empresas, numero } from "../lib/formato";
import { useRecurso } from "../lib/recurso";
import "../estilo/conta.css";

export function Compras() {
  const [params] = useSearchParams();
  const id = params.get("id");
  return <div className="pagina">{id ? <Detalhe key={id} id={id} nova={params.get("nova") === "1"} /> : <Lista />}</div>;
}

function Baixar({ id }: { id: string }) {
  const [andamento, setAndamento] = useState<number | null>(null);
  const baixar = async (formato: "xlsx" | "csv") => {
    setAndamento(0);
    try {
      salvar(await entregar(id, setAndamento), formato);
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setAndamento(null);
    }
  };
  return (
    <div className="baixar" aria-live="polite">
      <button type="button" className="botao" disabled={andamento !== null} onClick={() => baixar("xlsx")}>
        <Icone nome="compras" /> {andamento === null ? "Baixar Excel" : `Preparando ${Math.round(andamento * 100)}%`}
      </button>
      <button type="button" className="botao botao-claro" disabled={andamento !== null} onClick={() => baixar("csv")}>
        Baixar CSV
      </button>
    </div>
  );
}

function Lista() {
  const { dados, erro, tentarDeNovo } = useRecurso("compras", () => api<{ compras: Compra[] }>("/v1/compras"));
  const acesso = useAcesso().dados;
  const compras = dados?.compras;

  return (
    <>
      <h1>Compras</h1>
      {erro ? (
        <Falha mensagem="Não foi possível carregar suas compras." aoTentar={tentarDeNovo} />
      ) : !compras ? (
        <Carregando texto="Carregando compras" />
      ) : !compras.length ? (
        <Estado
          icone="compras"
          titulo="Nenhuma compra ainda"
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
          {acesso && !acesso.email && (
            <p className="nota">
              <span>
                Suas compras estão ligadas a este navegador. Para abrir em outro aparelho, gere um código em <Link to="/conta">Conta</Link>.
              </span>
            </p>
          )}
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
      <p>
        <Link to="/listas">Buscas salvas</Link>
      </p>
    </>
  );
}

const PRIMEIRAS = 30;

function Detalhe({ id, nova }: { id: string; nova: boolean }) {
  const { dados, erro, tentarDeNovo } = useRecurso(`compra:${id}`, () => primeiraParte(id));
  const [todas, setTodas] = useState(false);

  if (erro) {
    return (
      <>
        <h1>Compra</h1>
        <Falha mensagem="Não foi possível abrir esta compra." aoTentar={tentarDeNovo} />
        <Link to="/compras" className="botao botao-claro">
          Ver todas as compras
        </Link>
      </>
    );
  }
  if (!dados) return <Carregando texto="Carregando a compra" linhas={5} />;
  const { compra, colunas } = dados;
  const campo = (e: Celula[], nome: string) => {
    const v = e[colunas.indexOf(nome)];
    return v == null ? "" : String(v);
  };
  const mostradas = dados.empresas.slice(0, todas ? undefined : PRIMEIRAS);

  return (
    <>
      <header className={nova ? "compra-pronta" : undefined}>
        {nova && (
          <span className="estado-icone">
            <Icone nome="certo" tamanho={26} />
          </span>
        )}
        <h1>{nova ? "Compra feita. Seu arquivo está pronto" : empresas(compra.qtd)}</h1>
        <p>{compra.descricao}</p>
        <p>
          {nova && `${empresas(compra.qtd)} · `}
          {creditos(compra.creditos)} · {dataHora(compra.criada_em)}
        </p>
        <Baixar id={id} />
      </header>
      <h2>Empresas compradas</h2>
      <ul className="entregues">
        {mostradas.map((e, i) => {
          const fantasia = campo(e, "Nome fantasia");
          const telefone = campo(e, "Telefone");
          const email = campo(e, "E-mail");
          return (
            <li key={i}>
              <h3>{fantasia || campo(e, "Razão social")}</h3>
              {fantasia && <p>{campo(e, "Razão social")}</p>}
              <p className="apagado">
                {campo(e, "CNPJ")} · {campo(e, "Atividade")}
              </p>
              <p className="apagado">{["Endereço", "Bairro", "Cidade", "UF"].map((c) => campo(e, c)).filter(Boolean).join(", ")}</p>
              <p className="contatos">
                {telefone && (
                  <a href={`tel:+55${telefone.replace(/\D/g, "")}`}>
                    <Icone nome="telefone" tamanho={18} /> {telefone}
                  </a>
                )}
                {email && (
                  <a href={`mailto:${email}`}>
                    <Icone nome="email" tamanho={18} /> {email}
                  </a>
                )}
                {!telefone && !email && <span>Sem contato informado</span>}
              </p>
              {campo(e, "Contato pode ser do contador") && <p className="apagado">O contato pode ser do contador.</p>}
            </li>
          );
        })}
      </ul>
      {!todas && dados.empresas.length > PRIMEIRAS && (
        <button type="button" className="botao botao-claro" onClick={() => setTodas(true)}>
          Mostrar mais {numero(dados.empresas.length - PRIMEIRAS)}
        </button>
      )}
      {dados.partes > 1 && <p className="apagado">Aqui aparecem as primeiras {numero(dados.empresas.length)}. O arquivo traz todas.</p>}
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
