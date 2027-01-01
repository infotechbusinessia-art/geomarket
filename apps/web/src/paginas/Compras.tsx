import type { Celula } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AbasDeListas } from "../componentes/AbasDeListas";
import { Exportar } from "../componentes/Exportar";
import { Icone } from "../componentes/Icone";
import { DadosComprados } from "../componentes/Perfil";
import { SituacaoDoLead } from "../componentes/SituacaoDoLead";
import { avisar, Carregando, Dialogo, Estado, Falha } from "../componentes/ui";
import { useAcesso } from "../lib/acesso";
import { ESTADOS_DO_LEAD, nomeDoEstado, useAcompanhamento, type EstadoDoLead } from "../lib/acompanhamento";
import { api, mensagemDe, type Compra } from "../lib/api";
import { entregar, pedirParte } from "../lib/baixar";
import { capitalizar, creditos, dataHora, empresas, numero, plural } from "../lib/formato";
import { useRecurso } from "../lib/recurso";
import "../estilo/conta.css";

export function Compras() {
  const [params] = useSearchParams();
  const id = params.get("id");
  return <div className="pagina">{id ? <Detalhe key={id} id={id} nova={params.get("nova") === "1"} /> : <Lista />}</div>;
}

function Lista() {
  const { dados, erro, tentarDeNovo } = useRecurso("compras", () => api<{ compras: Compra[] }>("/v1/compras"));
  const acesso = useAcesso().dados;
  const lead = useAcompanhamento();
  const [exportando, setExportando] = useState<string | null>(null);
  const compras = dados?.compras;

  return (
    <>
      <h1>Listas</h1>
      <AbasDeListas />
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
          Depois de comprar, as empresas ficam aqui: você marca quem já procurou, filtra e baixa quando quiser.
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
              <li key={c.id} className="cartao compra-item">
                <div>
                  <h2>
                    <Link to={`/compras?id=${c.id}`}>{c.descricao}</Link>
                  </h2>
                  <p className="apagado">
                    {empresas(c.qtd)} · {creditos(c.creditos)} · {dataHora(c.criada_em)}{c.tipo === "admin" && " · compra do admin (sem crédito)"}
                  </p>
                </div>
                <p className="acoes">
                  <Link to={`/compras?id=${c.id}`} className="botao">
                    Abrir
                  </Link>
                  <button type="button" className="botao botao-claro" aria-label={`Exportar ${c.descricao}`} onClick={() => setExportando(c.id)}>
                    <Icone nome="compras" /> Exportar
                  </button>
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Exportar id={exportando} de={lead.de} temSituacao={lead.pronto} aoFechar={() => setExportando(null)} />
    </>
  );
}

const POR_TELA = 50;

function Detalhe({ id, nova }: { id: string; nova: boolean }) {
  const primeira = useRecurso(`compra:${id}`, () => pedirParte(id, 0));
  const lead = useAcompanhamento();
  /** Partes além da primeira, pedidas quando a pessoa anda na lista ou filtra. */
  const [resto, setResto] = useState<Array<{ empresas: Celula[][]; etiquetas: number[] }>>([]);
  const [carregando, setCarregando] = useState<number | null>(null);
  const [mostrar, setMostrar] = useState(POR_TELA);
  const [filtro, setFiltro] = useState<EstadoDoLead | "">("");
  const [marcadas, setMarcadas] = useState<ReadonlySet<number>>(new Set());
  const [aberta, setAberta] = useState<number | null>(null);
  const [exportando, setExportando] = useState(false);
  const [aplicando, setAplicando] = useState(false);

  const dados = primeira.dados;
  const empresasLidas = useMemo(() => [...(dados?.empresas ?? []), ...resto.flatMap((r) => r.empresas)], [dados, resto]);
  const etiquetas = useMemo(() => [...(dados?.etiquetas ?? []), ...resto.flatMap((r) => r.etiquetas)], [dados, resto]);
  const completa = dados !== null && resto.length + 1 >= dados.partes;

  const lerTudo = async () => {
    if (completa || carregando !== null) return;
    setCarregando(0);
    try {
      const e = await entregar(id, setCarregando);
      const n = dados!.empresas.length;
      // Uma entrada por parte, para `completa` continuar valendo pela quantidade.
      setResto([{ empresas: e.empresas.slice(n), etiquetas: e.etiquetas.slice(n) }, ...Array.from({ length: dados!.partes - 2 }, () => ({ empresas: [], etiquetas: [] }))]);
    } catch (e) {
      setFiltro("");
      avisar(mensagemDe(e));
    } finally {
      setCarregando(null);
    }
  };
  const lerMais = async () => {
    setMostrar((m) => m + POR_TELA);
    if (completa || mostrar + POR_TELA <= empresasLidas.length || carregando !== null) return;
    setCarregando(0);
    try {
      const parte = await pedirParte(id, resto.length + 1);
      setResto((r) => [...r, parte]);
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setCarregando(null);
    }
  };
  // O filtro só diz a verdade com a compra inteira à mão.
  useEffect(() => {
    if (filtro && dados) void lerTudo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtro, dados]);

  if (primeira.erro) {
    return (
      <>
        <h1>Compra</h1>
        <Falha mensagem="Não foi possível abrir esta compra." aoTentar={primeira.tentarDeNovo} />
        <Link to="/compras" className="botao botao-claro">
          Ver todas as compras
        </Link>
      </>
    );
  }
  if (!dados) return <Carregando texto="Carregando a compra" linhas={5} />;

  const { compra, colunas } = dados;
  const ver = (e: Celula[]) => (coluna: string) => {
    const x = e[colunas.indexOf(coluna)];
    return x == null ? "" : String(x);
  };
  const nomeDe = (e: Celula[]) => ver(e)("Nome fantasia") || ver(e)("Razão social") || ver(e)("Atividade");
  const visiveis = etiquetas.flatMap((t, i) => (!filtro || lead.de(t) === filtro ? [i] : []));
  const conta = (estado: EstadoDoLead) => etiquetas.reduce((n, t) => n + (lead.de(t) === estado ? 1 : 0), 0);
  const trabalhadas = etiquetas.length - conta("novo");
  const naTela = visiveis.slice(0, mostrar);

  const aplicar = async (estado: EstadoDoLead) => {
    setAplicando(true);
    try {
      const quais = [...marcadas];
      await lead.marcar(quais, estado);
      avisar(`${plural(quais.length, "empresa marcada", "empresas marcadas")} como ${nomeDoEstado(estado).toLowerCase()}.`);
      setMarcadas(new Set());
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setAplicando(false);
    }
  };

  return (
    <>
      <header className={nova ? "compra-pronta" : "compra-topo"}>
        {nova && (
          <span className="estado-icone">
            <Icone nome="certo" tamanho={26} />
          </span>
        )}
        <h1>{nova ? "Compra feita. Suas empresas estão aqui" : compra.descricao}</h1>
        {nova && <p>{compra.descricao}</p>}
        <p className="apagado">
          {empresas(compra.qtd)} · {creditos(compra.creditos)} · {dataHora(compra.criada_em)}
        </p>
        <p className="acoes">
          <button type="button" className="botao" onClick={() => setExportando(true)}>
            <Icone nome="compras" /> Exportar
          </button>
          <Link to="/compras" className="botao botao-claro">
            Todas as compras
          </Link>
        </p>
      </header>

      {lead.erro && <Falha mensagem="Não foi possível carregar a situação das empresas." aoTentar={lead.tentarDeNovo} />}
      {lead.pronto && (
        <section className="lead-progresso" aria-label="Andamento">
          <p>
            <strong>
              {numero(trabalhadas)} de {numero(etiquetas.length)}
            </strong>{" "}
            {completa ? "já trabalhadas" : "já trabalhadas, entre as abertas nesta tela"}
          </p>
          <span className="barra" aria-hidden="true">
            <i style={{ width: `${(100 * trabalhadas) / Math.max(1, etiquetas.length)}%` }} />
          </span>
          <div className="fichas fichas-rolagem" role="group" aria-label="Filtrar por situação">
            <button type="button" aria-pressed={!filtro} onClick={() => setFiltro("")}>
              Todas
            </button>
            {ESTADOS_DO_LEAD.map((x) => (
              <button
                key={x.id}
                type="button"
                aria-pressed={filtro === x.id}
                onClick={() => {
                  setFiltro(filtro === x.id ? "" : x.id);
                  setMostrar(POR_TELA);
                }}
              >
                <Icone nome={x.icone} tamanho={16} />
                {x.nome}
                {completa && ` (${numero(conta(x.id))})`}
              </button>
            ))}
          </div>
        </section>
      )}

      {marcadas.size > 0 && (
        <div className="barra-acao" role="region" aria-label="Empresas marcadas">
          <p>
            <strong>{numero(marcadas.size)}</strong>
            {marcadas.size === 1 ? "marcada" : "marcadas"}
          </p>
          <span className="acoes">
            <select className="campo" aria-label="Mudar a situação das marcadas" value="" disabled={aplicando} onChange={(e) => void aplicar(e.target.value as EstadoDoLead)}>
              <option value="" disabled>
                {aplicando ? "Salvando…" : "Marcar como…"}
              </option>
              {ESTADOS_DO_LEAD.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nome}
                </option>
              ))}
            </select>
            <button type="button" className="botao-icone" aria-label="Desmarcar todas" onClick={() => setMarcadas(new Set())}>
              <Icone nome="fechar" />
            </button>
          </span>
        </div>
      )}

      {carregando !== null && filtro ? (
        <p role="status">Lendo a compra inteira: {Math.round(carregando * 100)}%</p>
      ) : !visiveis.length ? (
        <p className="nota">{filtro ? `Nenhuma empresa com a situação “${nomeDoEstado(filtro)}”.` : "As empresas desta compra pediram para sair da base."}</p>
      ) : (
        <>
          {lead.pronto && (
            <label className="marcar">
              <input
                type="checkbox"
                checked={naTela.every((i) => marcadas.has(etiquetas[i]!))}
                onChange={(e) => setMarcadas(e.target.checked ? new Set(naTela.map((i) => etiquetas[i]!)) : new Set())}
              />
              Marcar as {numero(naTela.length)} desta tela
            </label>
          )}
          <ul className="leads">
            {naTela.map((i) => {
              const e = empresasLidas[i]!;
              const t = etiquetas[i]!;
              const v = ver(e);
              const nome = nomeDe(e);
              const fone = v("Telefone");
              const email = v("E-mail");
              return (
                <li key={i}>
                  <label className="leads-marca">
                    <input
                      type="checkbox"
                      aria-label={`Marcar ${nome}`}
                      disabled={!lead.pronto}
                      checked={marcadas.has(t)}
                      onChange={() =>
                        setMarcadas((m) => {
                          const n = new Set(m);
                          if (!n.delete(t)) n.add(t);
                          return n;
                        })
                      }
                    />
                  </label>
                  <div className="leads-texto">
                    <h3>
                      <button type="button" onClick={() => setAberta(i)}>
                        {nome}
                      </button>
                    </h3>
                    <p>{v("Tipo de negócio") || v("Atividade")}</p>
                    <p className="apagado">{[capitalizar(v("Bairro")), v("Cidade"), v("UF")].filter(Boolean).join(", ")}</p>
                  </div>
                  <p className="contatos">
                    {fone && (
                      <a href={`tel:+55${fone.replace(/\D/g, "")}`}>
                        <Icone nome="telefone" tamanho={18} /> {fone}
                      </a>
                    )}
                    {email && (
                      <a href={`mailto:${email}`}>
                        <Icone nome="email" tamanho={18} /> {email}
                      </a>
                    )}
                    {!fone && !email && <span>Sem contato informado</span>}
                  </p>
                  {lead.pronto && <SituacaoDoLead nome={nome} estado={lead.de(t)} aoMudar={(x) => lead.marcar([t], x)} />}
                </li>
              );
            })}
          </ul>
          {(visiveis.length > mostrar || (!completa && !filtro)) && (
            <button type="button" className="botao botao-claro" disabled={carregando !== null} onClick={() => void lerMais()}>
              {carregando !== null ? "Carregando…" : "Mostrar mais"}
            </button>
          )}
        </>
      )}

      <Dialogo aberto={aberta !== null} titulo="Empresa" gaveta aoFechar={() => setAberta(null)}>
        {aberta !== null && (
          <article className="perfil">
            <DadosComprados nivel={2} colunas={colunas} empresa={empresasLidas[aberta]!} etiqueta={etiquetas[aberta]!} titulo="Empresa" lead={lead} />
          </article>
        )}
      </Dialogo>
      <Exportar id={exportando ? id : null} de={lead.de} temSituacao={lead.pronto} inicial={filtro} aoFechar={() => setExportando(false)} />
    </>
  );
}
