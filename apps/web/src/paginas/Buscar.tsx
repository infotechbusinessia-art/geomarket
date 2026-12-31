import { MAX_EMPRESAS_POR_COMPRA, nomeDoSetor, somar } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { opcoesCidade, opcoesSetor, SETOR_INICIAL, TODOS } from "../componentes/escolhas";
import { Icone } from "../componentes/Icone";
import { Mapa } from "../componentes/Mapa";
import { Seletor } from "../componentes/Seletor";
import { avisar, Carregando, Dialogo, Estado, Falha } from "../componentes/ui";
import { api, mensagemDe, type Empresa, type ResultadoBusca } from "../lib/api";
import { bairros, contagens, mapaSp } from "../lib/dados";
import { capitalizar, creditos, empresas, numero, plural, PORTES } from "../lib/formato";
import { carrinho, minhaBase } from "../lib/guardado";

const CONTATOS = [
  ["", "Todas"],
  ["algum", "Com telefone ou e-mail"],
  ["telefone", "Com telefone"],
  ["email", "Com e-mail"],
] as const;

const paraCarrinho = (e: Empresa) => ({
  id: e.id,
  nome: capitalizar(e.nome),
  atividade: e.atividade,
  cidade: e.cidade,
  ei: e.ei,
});

export function Buscar() {
  const [params, setParams] = useSearchParams();
  const { dados: base, erro: erroBase, tentarDeNovo: recarregarBase } = contagens.usar();
  const mapa = mapaSp.usar().dados;

  const cidade = params.get("cidade") ?? "";
  const setorUrl = params.get("setor") ?? (cidade ? TODOS : SETOR_INICIAL);
  const setor = setorUrl === TODOS ? null : setorUrl;
  const bairro = params.get("bairro") ?? "";
  const contato = params.get("contato") ?? "";
  const ei = params.get("ei") === "1";
  const noMapa = params.get("ver") === "mapa";

  const mudar = (novos: Record<string, string>) =>
    setParams(
      (atual) => {
        const p = new URLSearchParams(atual);
        if ("cidade" in novos) p.delete("bairro");
        // Sem isso, limpar a cidade trocaria "todos os setores" pelo setor inicial.
        p.set("setor", setorUrl);
        for (const [k, v] of Object.entries(novos)) v ? p.set(k, v) : p.delete(k);
        return p;
      },
      { replace: true, preventScrollReset: true },
    );

  const [lista, setLista] = useState<Empresa[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [erro, setErro] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [adicionando, setAdicionando] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);

  const consulta = useMemo(() => {
    const q = new URLSearchParams();
    if (cidade) q.set("cidade", cidade);
    if (setor) q.set("setor", setor);
    if (bairro) q.set("bairro", bairro);
    if (contato) q.set("contato", contato);
    if (ei) q.set("ei", "1");
    return q.toString();
  }, [cidade, setor, bairro, contato, ei]);
  const semEscolha = !cidade && !setor;

  useEffect(() => {
    setLista([]);
    setTotal(null);
    setErro("");
    if (semEscolha) return;
    let ativo = true;
    setBuscando(true);
    api<ResultadoBusca>(`/api/busca?${consulta}`)
      .then((r) => {
        if (!ativo) return;
        setLista(r.empresas);
        setTotal(r.total);
      })
      .catch((e) => ativo && setErro(mensagemDe(e)))
      .finally(() => ativo && setBuscando(false));
    return () => {
      ativo = false;
    };
  }, [consulta, semEscolha, tentativa]);

  const itens = carrinho.usar();
  const noCarrinho = useMemo(() => new Set(itens.map((i) => i.id)), [itens]);
  const conhecidas = minhaBase.usar();
  const idsConhecidos = useMemo(
    () => new Set(conhecidas?.encontradas.map((e) => e.id)),
    [conhecidas],
  );

  const mostrarMais = async () => {
    setBuscando(true);
    try {
      const pagina = Math.floor(lista.length / 30) + 1;
      const r = await api<ResultadoBusca>(`/api/busca?${consulta}&pagina=${pagina}`);
      setLista((l) => [...l, ...r.empresas]);
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setBuscando(false);
    }
  };

  const adicionarTodas = async () => {
    setAdicionando(true);
    try {
      const r = await api<ResultadoBusca>(`/api/busca?${consulta}&limite=${MAX_EMPRESAS_POR_COMPRA}`);
      const novas = r.empresas.filter((e) => !e.comprada && !idsConhecidos.has(e.id));
      const entraram = carrinho.adicionar(novas.map(paraCarrinho));
      const puladas = r.empresas.length - novas.length;
      avisar(
        [
          entraram
            ? `${empresas(entraram)} no carrinho (${creditos(entraram)}).`
            : "Nenhuma empresa nova para adicionar.",
          puladas ? `${numero(puladas)} já ${puladas === 1 ? "era sua" : "eram suas"}.` : "",
        ].join(" "),
      );
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setAdicionando(false);
    }
  };

  if (erroBase) {
    return (
      <div className="pagina">
        <Falha mensagem="Não foi possível carregar os dados." aoTentar={recarregarBase} />
      </div>
    );
  }
  if (!base) {
    return (
      <div className="pagina">
        <h1 className="so-leitor">Buscar empresas</h1>
        <Carregando texto="Carregando a base" linhas={5} />
      </div>
    );
  }

  const nomeCidade = base.cidades[cidade]?.[0];
  const nomeSetor = setor ? nomeDoSetor(base, setor) : "Todos os setores";
  const contagem = somar(base, cidade || null, setor);
  const filtrosAtivos = [bairro, contato, ei].filter(Boolean).length;
  const quantasTodas = Math.min(total ?? 0, MAX_EMPRESAS_POR_COMPRA);

  return (
    <div className={`busca${noMapa ? " busca-no-mapa" : ""}`}>
      <div className="busca-filtros">
        <h1 className="so-leitor">Buscar empresas</h1>
        <Seletor
          rotulo="Setor"
          valor={setorUrl}
          opcoes={opcoesSetor(base, cidade || null)}
          dica="Ex.: restaurante, farmácia, oficina"
          aoEscolher={(v) => mudar({ setor: v })}
        />
        <Seletor
          rotulo="Cidade"
          valor={cidade}
          opcoes={opcoesCidade(base, setor)}
          dica="Digite o nome da cidade"
          aoEscolher={(v) => mudar({ cidade: v })}
        />
        <button
          type="button"
          className="botao botao-claro busca-mais-filtros"
          onClick={() => setFiltrosAbertos(true)}
        >
          <Icone nome="filtro" />
          Filtros
          {filtrosAtivos > 0 && <b className="contador">{filtrosAtivos}</b>}
        </button>
        <div className="alternar" role="group" aria-label="Forma de ver">
          <button type="button" aria-pressed={!noMapa} onClick={() => mudar({ ver: "" })}>
            <Icone nome="lista" /> Lista
          </button>
          <button type="button" aria-pressed={noMapa} onClick={() => mudar({ ver: "mapa" })}>
            <Icone nome="mapa" /> Mapa
          </button>
        </div>
      </div>

      <section className="busca-lista" aria-label="Resultado" aria-busy={buscando}>
        {semEscolha ? (
          <Estado icone="mapa" titulo="Escolha uma cidade ou um setor">
            Para listar empresas de todos os setores, escolha antes uma cidade.
          </Estado>
        ) : erro ? (
          <Falha mensagem={erro} aoTentar={() => setTentativa((t) => t + 1)} />
        ) : total === null ? (
          <Carregando texto="Buscando empresas" linhas={6} />
        ) : (
          <>
            <header className="resumo">
              <div>
                <h2 aria-live="polite">{empresas(total)}</h2>
                <p>
                  {nomeSetor} · {nomeCidade ?? "todo o estado"}
                  {bairro && ` · ${capitalizar(bairro)}`}
                </p>
                <p className="apagado">
                  {total > 0 && "1 crédito por empresa. "}
                  {(contagem.ei > 0 || contagem.mei > 0) &&
                    !ei &&
                    `Fora da lista: ${[
                      contagem.ei &&
                        plural(contagem.ei, "empresário individual", "empresários individuais"),
                      contagem.mei && `${plural(contagem.mei, "MEI", "MEIs")} (não vendemos)`,
                    ]
                      .filter(Boolean)
                      .join(" e ")}.`}
                </p>
              </div>
              {quantasTodas > 1 && (
                <button
                  type="button"
                  className="botao botao-claro"
                  disabled={adicionando}
                  onClick={adicionarTodas}
                >
                  {adicionando
                    ? "Adicionando…"
                    : total > quantasTodas
                      ? `Adicionar as ${quantasTodas} primeiras`
                      : `Adicionar todas as ${quantasTodas}`}
                </button>
              )}
            </header>

            {total === 0 && (
              <Estado
                icone="buscar"
                titulo="Nenhuma empresa com esses filtros"
                acao={
                  <button
                    type="button"
                    className="botao"
                    onClick={() =>
                      filtrosAtivos
                        ? mudar({ bairro: "", contato: "", ei: "" })
                        : mudar({ cidade: "" })
                    }
                  >
                    {filtrosAtivos ? "Limpar filtros" : "Ver em todo o estado"}
                  </button>
                }
              >
                A base de teste é uma amostra. Tente outra cidade ou um setor mais amplo.
              </Estado>
            )}

            <ul className="empresas">
              {lista.map((e) => (
                <CartaoEmpresa
                  key={e.id}
                  e={e}
                  noCarrinho={noCarrinho.has(e.id)}
                  conhecida={idsConhecidos.has(e.id)}
                  cheio={itens.length >= MAX_EMPRESAS_POR_COMPRA}
                />
              ))}
            </ul>
            {lista.length < total && (
              <button
                type="button"
                className="botao botao-claro mostrar-mais"
                disabled={buscando}
                onClick={mostrarMais}
              >
                {buscando ? "Carregando…" : `Mostrar mais (${numero(total - lista.length)})`}
              </button>
            )}
          </>
        )}
      </section>

      <aside className="busca-mapa" aria-label="Mapa">
        {mapa ? (
          <Mapa
            mapa={mapa}
            contagens={base}
            setor={setor}
            cidade={cidade || null}
            aoEscolher={(codigo, nome) =>
              base.cidades[codigo]
                ? mudar({ cidade: codigo })
                : avisar(`${nome} não tem empresas nesta amostra.`)
            }
          />
        ) : (
          <div className="mapa osso" />
        )}
        <div className="mapa-ficha">
          {nomeCidade ? (
            <>
              <p>
                <strong>{nomeCidade}</strong>
                {empresas(total ?? contagem.pj)} em {nomeSetor}
                {filtrosAtivos > 0 && ", com filtros"}
              </p>
              <button type="button" className="botao" onClick={() => mudar({ ver: "" })}>
                Ver lista
              </button>
            </>
          ) : (
            <p>
              <strong>Toque em uma cidade</strong>
              Aproxime com dois dedos ou pelos botões.
            </p>
          )}
        </div>
      </aside>

      {itens.length > 0 && (
        <div className="barra-carrinho">
          <p>
            <strong>{creditos(itens.length)}</strong>
            {empresas(itens.length)} no carrinho
          </p>
          <Link to="/carrinho" className="botao">
            Ver carrinho
          </Link>
        </div>
      )}

      <Dialogo aberto={filtrosAbertos} titulo="Filtros" aoFechar={() => setFiltrosAbertos(false)}>
        <fieldset className="grupo">
          <legend>Contato</legend>
          {CONTATOS.map(([valor, nome]) => (
            <label key={valor} className="marcar">
              <input
                type="radio"
                name="contato"
                checked={contato === valor}
                onChange={() => mudar({ contato: valor })}
              />
              {nome}
            </label>
          ))}
        </fieldset>
        <FiltroBairro
          cidade={cidade}
          divisao={setor?.slice(0, 2) ?? null}
          valor={bairro}
          aoMudar={(b) => mudar({ bairro: b })}
        />
        <label className="marcar">
          <input type="checkbox" checked={ei} onChange={(e) => mudar({ ei: e.target.checked ? "1" : "" })} />
          <span>
            Incluir empresários individuais
            <small>São pessoas físicas: vão sem telefone, sem e-mail e com CNPJ parcial.</small>
          </span>
        </label>
        <div className="dialogo-acoes">
          <button
            type="button"
            className="botao botao-claro"
            onClick={() => mudar({ bairro: "", contato: "", ei: "" })}
          >
            Limpar
          </button>
          <button type="button" className="botao" onClick={() => setFiltrosAbertos(false)}>
            {total === null ? "Aplicar" : `Ver ${empresas(total)}`}
          </button>
        </div>
      </Dialogo>
    </div>
  );
}

function FiltroBairro({
  cidade,
  divisao,
  valor,
  aoMudar,
}: {
  cidade: string;
  divisao: string | null;
  valor: string;
  aoMudar: (bairro: string) => void;
}) {
  const { dados } = bairros.usar(Boolean(cidade));
  const lista = Object.entries(dados?.[cidade] ?? {})
    .map(([nome, porSetor]) => ({
      nome,
      n: Object.entries(porSetor).reduce(
        (s, [d, [pj]]) => (!divisao || d === divisao ? s + pj : s),
        0,
      ),
    }))
    .filter((b) => b.n > 0)
    .sort((a, b) => b.n - a.n || a.nome.localeCompare(b.nome, "pt-BR"));

  return (
    <label className="grupo">
      Bairro
      <select
        className="campo"
        value={valor}
        disabled={!cidade || !dados}
        onChange={(e) => aoMudar(e.target.value)}
      >
        <option value="">{cidade ? "Todos os bairros" : "Escolha antes uma cidade"}</option>
        {lista.map((b) => (
          <option key={b.nome} value={b.nome}>
            {capitalizar(b.nome)} ({b.n})
          </option>
        ))}
      </select>
    </label>
  );
}

function CartaoEmpresa({
  e,
  noCarrinho,
  conhecida,
  cheio,
}: {
  e: Empresa;
  noCarrinho: boolean;
  conhecida: boolean;
  cheio: boolean;
}) {
  const nome = capitalizar(e.nome);
  return (
    <li className={`empresa${e.comprada || conhecida ? " empresa-sua" : ""}`}>
      <div className="empresa-texto">
        <h3>{nome}</h3>
        <p>{e.atividade}</p>
        <p className="apagado">
          {[e.bairro && capitalizar(e.bairro), e.cidade].filter(Boolean).join(", ")}
          {e.abertura && ` · desde ${e.abertura.slice(0, 4)}`}
          {e.porte && PORTES[e.porte] && ` · ${PORTES[e.porte]}`}
        </p>
        <ul className="etiquetas">
          {e.telefone && (
            <li>
              <Icone nome="telefone" tamanho={14} /> Telefone
            </li>
          )}
          {e.email && (
            <li>
              <Icone nome="email" tamanho={14} /> E-mail
            </li>
          )}
          {!e.telefone && !e.email && <li className="etiqueta-fraca">Sem contato</li>}
          {e.ei && <li className="etiqueta-fraca">Empresário individual</li>}
        </ul>
      </div>
      {e.comprada ? (
        <Link to="/compras" className="empresa-situacao">
          Já comprada
        </Link>
      ) : noCarrinho ? (
        <button
          type="button"
          className="botao botao-marcado"
          aria-label={`Tirar ${nome} do carrinho`}
          onClick={() => carrinho.remover([e.id])}
        >
          <Icone nome="certo" /> No carrinho
        </button>
      ) : (
        <button
          type="button"
          className="botao botao-claro"
          aria-label={`Adicionar ${nome} ao carrinho por 1 crédito`}
          onClick={() =>
            cheio
              ? avisar(`O limite é de ${MAX_EMPRESAS_POR_COMPRA} empresas por compra.`)
              : carrinho.adicionar([paraCarrinho(e)])
          }
        >
          {conhecida ? "Na sua base" : "Adicionar · 1 crédito"}
        </button>
      )}
    </li>
  );
}

