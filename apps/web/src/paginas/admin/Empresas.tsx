import { UFS } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Icone } from "../../componentes/Icone";
import { Carregando, Dialogo, Etiqueta, Falha, Numeros } from "../../componentes/ui";
import { api, mensagemDe } from "../../lib/api";
import { dataHora, empresas as tantas, numero } from "../../lib/formato";
import { subtipos } from "../../lib/pacote";
import { useRecurso } from "../../lib/recurso";
import { Barra, cnpjFormatado, FRENTES, pct } from "./comum";
import { Detalhe } from "./Detalhe";

export type Tipo = { id: number; chave: string; nome: string; grupo: string; confianca: number; origem: string };
export type EmpresaResumida = {
  cnpj: string;
  nome: string;
  uf: string;
  cidade: string | null;
  cnae: string;
  subtipo: Tipo | null;
  revisar: boolean;
  site: string | null;
  cardapio: { url: string | null; itens: number; faixa: number | null } | null;
  nota: number | null;
  avaliacoes: number | null;
  sancao: "sim" | "nao" | "nao_verificado";
  divida: "sim" | "nao" | "nao_verificado";
  frentes: Record<"A" | "B" | "C" | "D", boolean>;
  atualizado_em: number;
};
type Pagina = { empresas: EmpresaResumida[]; cursor: string | null; parcial: boolean };
type Contas = { total: number; revisar: number; A: number; B: number; C: number; D: number; site: number; cardapio: number; nota: number; sancao: number; sancao_nao_verificada: number };
type Cobertura = { total: Contas; ultima: number | null; por_uf: Array<Contas & { uf: string }>; por_subtipo: Array<Contas & { id: number; nome: string; grupo: string }>; calculado_em: number };

/** Grupos da taxonomia (data/ref/subtipos.json): a API filtra pela chave. */
const GRUPOS: Array<[chave: string, nome: string]> = [
  ["alimentacao", "Alimentação fora do lar"],
  ["mercados", "Mercados e alimentos"],
  ["farmacia", "Farmácia e perfumaria"],
  ["beleza", "Beleza e bem-estar"],
  ["esporte", "Esporte e atividade física"],
  ["animais", "Animais"],
  ["automotivo", "Automotivo"],
  ["saude", "Saúde"],
  ["moda", "Moda"],
  ["construcao", "Construção"],
  ["casa_servicos", "Casa e serviços"],
];
const SIM_NAO: Array<[string, string]> = [["sim", "Sim"], ["nao", "Não"]];
const VERIFICACAO: Array<[string, string]> = [["sim", "Consta"], ["nao", "Não consta"], ["nao_verificado", "Não verificado"]];
const ESTADOS: Array<[string, string]> = [
  ["achou", "Encontrou"],
  ["nao_achou", "Não encontrou"],
  ["pendente", "Na fila"],
  ["erro", "Erro"],
  ["bloqueada", "Fonte bloqueou"],
  ["nao_verificada", "Não verificada"],
];
/** Filtros da API que aparecem no endereço da página: dá para guardar e voltar. */
const CAMPOS = ["q", "uf", "grupo", "subtipo", "frente", "estado", "conf_min", "conf_max", "revisar", "site", "cardapio", "nota_min", "sancao", "divida", "desde", "ordem"] as const;
type Campo = (typeof CAMPOS)[number];

export function Empresas() {
  const [params, setParams] = useSearchParams();
  const filtros = useMemo(() => {
    const p = new URLSearchParams();
    for (const k of CAMPOS) if (params.get(k)) p.set(k, params.get(k)!);
    return p;
  }, [params]);
  const chave = filtros.toString();
  const aberta = params.get("cnpj");
  const revisando = filtros.get("revisar") === "1";

  const mudar = (novo: Partial<Record<Campo | "cnpj", string>>) =>
    setParams(
      (atual) => {
        const p = new URLSearchParams(atual);
        for (const [k, v] of Object.entries(novo)) {
          if (v) p.set(k, v);
          else p.delete(k);
        }
        return p;
      },
      { replace: true, preventScrollReset: true },
    );
  const limpar = () => mudar(Object.fromEntries(CAMPOS.map((k) => [k, ""])));

  const [vez, setVez] = useState(0);
  const primeira = useRecurso(`admin-empresas:${chave}:${vez}`, () => api<Pagina>(`/api/admin/empresas?${chave}`).catch((e) => ({ erro: mensagemDe(e) })));
  const [mais, setMais] = useState<{ de: string; paginas: Pagina[] }>({ de: "", paginas: [] });
  const [lendo, setLendo] = useState(false);
  const [erroMais, setErroMais] = useState("");
  const aqui = `${chave}:${vez}`;
  const extras = mais.de === aqui ? mais.paginas : [];
  const ok = primeira.dados && "empresas" in primeira.dados ? primeira.dados : null;
  const lista = ok ? [ok, ...extras].flatMap((p) => p.empresas) : [];
  const ultima = extras.at(-1) ?? ok;

  const carregarMais = async () => {
    setLendo(true);
    setErroMais("");
    try {
      const p = await api<Pagina>(`/api/admin/empresas?${chave}${chave ? "&" : ""}cursor=${encodeURIComponent(ultima!.cursor!)}`);
      setMais({ de: aqui, paginas: [...extras, p] });
    } catch (e) {
      setErroMais(mensagemDe(e));
    } finally {
      setLendo(false);
    }
  };

  const onde = lista.findIndex((e) => e.cnpj === aberta);
  const vizinha = (passo: number) => lista[onde + passo]?.cnpj;

  return (
    <section className="admin-empresas" aria-label="Empresas enriquecidas">
      <CoberturaNoTopo revisando={revisando} aoRevisar={() => mudar({ revisar: revisando ? "" : "1" })} />
      <FiltrosDeEmpresas filtros={filtros} mudar={mudar} limpar={limpar} />

      <div className="admin-topo">
        <p role="status">
          {primeira.erro || (primeira.dados && !ok) ? "" : !ok ? "Buscando…" : `${tantas(lista.length)} ${ultima?.cursor ? "até aqui" : "no total"}`}
          {ok && ultima?.parcial && ". O filtro é raro: continue para examinar o resto."}
        </p>
        <a className="botao botao-claro" href={`/api/admin/empresas/exportar?${chave}`} download>
          <Icone nome="compras" /> CSV
        </a>
      </div>

      {primeira.erro || (primeira.dados && !ok) ? (
        <Falha mensagem={primeira.dados && "erro" in primeira.dados ? primeira.dados.erro : "Não foi possível buscar."} aoTentar={() => setVez((v) => v + 1)} />
      ) : !ok ? (
        <Carregando linhas={4} />
      ) : !lista.length ? (
        <p className="nota">{revisando ? "Nada para revisar com estes filtros." : "Nenhuma empresa com estes filtros."}</p>
      ) : (
        <table className="tabela-cartoes" role="table">
          <thead role="rowgroup">
            <tr role="row">
              {["Empresa", "Tipo de negócio", "Frentes", "Achados", "Regularidade", "Atualizada"].map((t) => (
                <th key={t} role="columnheader" scope="col">
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {lista.map((e) => (
              <tr key={e.cnpj} role="row">
                <td role="cell">
                  <button type="button" className="ligacao" onClick={() => mudar({ cnpj: e.cnpj })}>
                    {e.nome || "Sem nome"}
                  </button>
                  <small>
                    {cnpjFormatado(e.cnpj)} · {[e.cidade, e.uf].filter(Boolean).join(", ")}
                  </small>
                </td>
                <td role="cell" data-nome="Tipo">
                  <span>
                    {e.subtipo?.nome ?? "Não identificado"} {e.subtipo && <small>{e.subtipo.origem === "admin" ? "corrigido à mão" : `${e.subtipo.confianca}% de confiança`}</small>}
                  </span>
                  {e.revisar && <Etiqueta tom="atencao" icone="alerta">Revisar</Etiqueta>}
                </td>
                <td role="cell" data-nome="Frentes">
                  <span className="marcas-frente">
                    {FRENTES.map(([f, nome]) => (
                      <span key={f} className={e.frentes[f] ? "marca-frente verificada" : "marca-frente"} title={`${nome}: ${e.frentes[f] ? "verificada" : "não verificada"}`}>
                        {f}
                        <Icone nome={e.frentes[f] ? "certo" : "tracinho"} tamanho={12} />
                        <span className="so-leitor">
                          {nome} {e.frentes[f] ? "verificada" : "não verificada"}
                        </span>
                      </span>
                    ))}
                  </span>
                </td>
                <td role="cell" data-nome="Achados">
                  <span className="linha-etiquetas">
                    {e.site && <Etiqueta tom="certo" icone="site">Site</Etiqueta>}
                    {e.cardapio && <Etiqueta tom="certo" icone="cardapio">{e.cardapio.itens ? `${numero(e.cardapio.itens)} itens` : "Cardápio"}</Etiqueta>}
                    {e.nota !== null && <Etiqueta tom="certo" icone="estrela">{e.nota.toLocaleString("pt-BR")}</Etiqueta>}
                    {!e.site && !e.cardapio && e.nota === null && "Nada"}
                  </span>
                </td>
                <td role="cell" data-nome="Regularidade">
                  <Regularidade e={e} />
                </td>
                <td role="cell" data-nome="Atualizada">
                  {dataHora(e.atualizado_em)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {erroMais && <Falha mensagem={erroMais} />}
      {ok && ultima?.cursor && (
        <button type="button" className="botao botao-claro" disabled={lendo} onClick={() => void carregarMais()}>
          {lendo ? "Carregando…" : ultima.parcial ? "Continuar procurando" : "Carregar mais"}
        </button>
      )}

      <Dialogo aberto={Boolean(aberta)} titulo={revisando ? "Revisar tipo de negócio" : "Empresa enriquecida"} gaveta aoFechar={() => mudar({ cnpj: "" })}>
        {aberta && (
          <>
            {onde >= 0 && lista.length > 1 && (
              <div className="fila">
                <button type="button" className="botao botao-claro" disabled={!vizinha(-1)} onClick={() => mudar({ cnpj: vizinha(-1)! })}>
                  Anterior
                </button>
                <span>
                  {numero(onde + 1)} de {numero(lista.length)}
                </span>
                <button type="button" className="botao botao-claro" disabled={!vizinha(1)} onClick={() => mudar({ cnpj: vizinha(1)! })}>
                  Próxima
                </button>
              </div>
            )}
            <Detalhe
              key={aberta}
              cnpj={aberta}
              aoCorrigir={() => {
                // Na fila de revisão, corrigir já leva à seguinte.
                if (revisando && vizinha(1)) mudar({ cnpj: vizinha(1)! });
              }}
            />
          </>
        )}
      </Dialogo>
    </section>
  );
}

function Regularidade({ e }: { e: EmpresaResumida }) {
  const consta = [e.sancao === "sim" && "Sanção", e.divida === "sim" && "Dívida ativa"].filter(Boolean).join(" e ");
  if (consta) return <Etiqueta tom="erro" icone="alerta">{consta}</Etiqueta>;
  if (e.sancao === "nao_verificado" && e.divida === "nao_verificado") return <Etiqueta icone="relogio">Não verificada</Etiqueta>;
  // Uma lista verificada não vale pela outra.
  if (e.sancao === "nao_verificado" || e.divida === "nao_verificado") return <Etiqueta icone="relogio">{e.sancao === "nao_verificado" ? "Falta ver sanção" : "Falta ver dívida"}</Etiqueta>;
  return <Etiqueta tom="certo" icone="certo">Nada consta</Etiqueta>;
}

function CoberturaNoTopo({ revisando, aoRevisar }: { revisando: boolean; aoRevisar: () => void }) {
  const { dados, erro, tentarDeNovo } = useRecurso("admin-cobertura", () => api<Cobertura>("/api/admin/empresas/resumo"));
  if (erro) return <Falha mensagem="Não foi possível calcular a cobertura." aoTentar={tentarDeNovo} />;
  if (!dados) return <Carregando linhas={1} />;
  const t = dados.total;
  if (!t.total) return <p className="nota">Nenhuma empresa enriquecida chegou ao painel ainda. Os robôs mandam os resultados a cada lote.</p>;
  const linhas = (itens: Array<Contas & { nome: string }>) => (
    <div className="rolagem" tabIndex={0} role="region" aria-label="Cobertura em tabela">
      <table>
        <thead>
          <tr>
            {["", "Empresas", "A", "B", "C", "D", "Site", "Cardápio", "Nota", "Revisar"].map((c) => (
              <th key={c} scope="col">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {itens.map((x) => (
            <tr key={x.nome}>
              <td>{x.nome}</td>
              <td>{numero(x.total)}</td>
              {(["A", "B", "C", "D", "site", "cardapio", "nota"] as const).map((k) => (
                <td key={k}>{pct(x[k], x.total)}</td>
              ))}
              <td>{numero(x.revisar)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="cartao bloco">
      <header>
        <h2>Cobertura</h2>
        <button type="button" className={revisando ? "botao botao-marcado" : "botao"} aria-pressed={revisando} onClick={aoRevisar}>
          Fila de revisão ({numero(t.revisar)})
        </button>
      </header>
      <Numeros
        itens={[
          ["Empresas enriquecidas", numero(t.total), dados.ultima ? `última em ${dataHora(dados.ultima)}` : undefined],
          ["Com site", numero(t.site), pct(t.site, t.total)],
          ["Com cardápio ou produtos", numero(t.cardapio), pct(t.cardapio, t.total)],
          ["Com nota de clientes", numero(t.nota), pct(t.nota, t.total)],
        ]}
      />
      <ul className="cobertura">
        {FRENTES.map(([f, nome]) => (
          <li key={f} title={`${numero(t[f])} de ${numero(t.total)} verificadas`}>
            <span>
              <b>{f}</b> {nome}
            </span>
            <span>
              {numero(t[f])} · {pct(t[f], t.total)}
            </span>
            <Barra pct={(100 * t[f]) / t.total} />
          </li>
        ))}
      </ul>
      <p className="apagado">
        {numero(t.sancao)} com sanção e {numero(t.sancao_nao_verificada)} ainda sem verificação de sanção. Calculado em {dataHora(dados.calculado_em)}.
      </p>
      <details>
        <summary>Por estado</summary>
        {linhas(dados.por_uf.map((x) => ({ ...x, nome: x.uf })))}
      </details>
      <details>
        <summary>Por tipo de negócio</summary>
        {linhas(dados.por_subtipo.map((x) => ({ ...x })))}
      </details>
    </div>
  );
}

function FiltrosDeEmpresas({ filtros, mudar, limpar }: { filtros: URLSearchParams; mudar: (novo: Partial<Record<Campo, string>>) => void; limpar: () => void }) {
  const [texto, setTexto] = useState(filtros.get("q") ?? "");
  useEffect(() => setTexto(filtros.get("q") ?? ""), [filtros]);
  const { dados: tipos } = useRecurso("subtipos", async () => (await subtipos()).subtipos);
  const nomeDoGrupo = GRUPOS.find(([k]) => k === filtros.get("grupo"))?.[1];
  const ligados = [...filtros.keys()].filter((k) => k !== "q" && k !== "ordem").length;
  const escolha = (campo: Campo, nome: string, opcoes: Array<[string, string]>, junto: Partial<Record<Campo, string>> = {}) => (
    <label>
      {nome}
      <select className="campo" value={filtros.get(campo) ?? ""} onChange={(e) => mudar({ ...junto, [campo]: e.target.value })}>
        <option value="">Tanto faz</option>
        {opcoes.map(([v, rotulo]) => (
          <option key={v} value={v}>
            {rotulo}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form
      className="cartao bloco"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        mudar({ q: texto.trim() });
      }}
    >
      <div className="comparar">
        <label className="grupo">
          CNPJ ou começo do nome
          <input className="campo" type="search" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="00.000.000/0001-00 ou padaria" />
        </label>
        <button className="botao">Buscar</button>
      </div>
      <details open={ligados > 0 || undefined}>
        <summary>
          Filtros {ligados > 0 && <b className="contador">{ligados}</b>}
        </summary>
        <div className="filtros-grade">
          {escolha("uf", "Estado", Object.keys(UFS).sort().map((uf) => [uf, uf]))}
          {escolha("grupo", "Grupo de atividade (CNAE)", GRUPOS, { subtipo: "" })}
          {escolha("subtipo", "Tipo de negócio", [["0", "Não identificado"], ...(tipos ?? []).filter((t) => !nomeDoGrupo || t.grupo === nomeDoGrupo).map((t): [string, string] => [String(t.id), t.nome])])}
          {escolha("frente", "Frente", FRENTES.map(([f, nome]) => [f, `${f}: ${nome}`]), { estado: "" })}
          {filtros.get("frente") && escolha("estado", "Situação da frente", ESTADOS)}
          <label>
            Confiança do tipo
            <select
              className="campo"
              value={`${filtros.get("conf_min") ?? ""}-${filtros.get("conf_max") ?? ""}`}
              onChange={(e) => {
                const [conf_min = "", conf_max = ""] = e.target.value.split("-");
                mudar({ conf_min, conf_max });
              }}
            >
              <option value="-">Tanto faz</option>
              <option value="80-">Alta, 80 ou mais</option>
              <option value="60-79">Média, de 60 a 79</option>
              <option value="-59">Baixa, menos de 60</option>
            </select>
          </label>
          {escolha("site", "Tem site", SIM_NAO)}
          {escolha("cardapio", "Tem cardápio", SIM_NAO)}
          {escolha("nota_min", "Nota de clientes", [["3", "3 ou mais"], ["4", "4 ou mais"], ["4.5", "4,5 ou mais"]])}
          {escolha("sancao", "Sanção", VERIFICACAO)}
          {escolha("divida", "Dívida ativa", VERIFICACAO)}
          <label>
            Atualizada desde
            <input className="campo" type="date" value={filtros.get("desde") ?? ""} onChange={(e) => mudar({ desde: e.target.value })} />
          </label>
          {escolha("ordem", "Ordem", [["nome", "Nome"]])}
        </div>
      </details>
      {(ligados > 0 || filtros.has("q")) && (
        <button type="button" className="botao botao-claro" onClick={limpar}>
          Limpar tudo
        </button>
      )}
    </form>
  );
}

