import { B, compactar, MAX_EMPRESAS_POR_COMPRA, nomeDoSetor, type Nivel } from "@infotech/core";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AUTOMATICO,
  nomeDaArea,
  nomeDoLugar,
  nomeDoPublico,
  opcoesCategoria,
  opcoesLugar,
  opcoesPublico,
  tituloDaBusca,
  TODOS,
} from "../componentes/escolhas";
import { Filtros } from "../componentes/Filtros";
import { Icone } from "../componentes/Icone";
import { PainelDeMercado } from "../componentes/PainelDeMercado";
import { Seletor } from "../componentes/Seletor";
import { avisar, Carregando, Dialogo, Estado, Falha } from "../componentes/ui";
import { api, mensagemDe, type Previa } from "../lib/api";
import { buscar, BuscaGrande, contarPorMunicipio, noEstadoInteiro, type Achados } from "../lib/busca";
import { compradoresDe, escreverConsulta, filtrosLigados, lerConsulta, type Consulta } from "../lib/consulta";
import { useCompradas } from "../lib/compradas";
import { creditos, empresas, numero, plural } from "../lib/formato";
import { carrinho, linhasDaMinhaBase, linhasNoCarrinho, minhaBase, quantasNoCarrinho } from "../lib/guardado";
import { montarLote, NIVEIS, selecionar } from "../lib/lote";
import { brasil, categorias, cidades, cnae, estado, municipio, subtipos } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import type { FichaDoPonto } from "../mapa/Mapa";

const Mapa = lazy(() => import("../mapa/Mapa").then((m) => ({ default: m.Mapa })));

const VISTAS = [
  ["lista", "Lista", "lista"],
  ["mapa", "Mapa", "mapa"],
  ["mercado", "Mercado", "mercado"],
] as const;

/** Espera a pessoa parar de mexer nos filtros antes de pedir algo ao servidor. */
function useAssentado<T>(valor: T, ms: number): T {
  const [v, setV] = useState(valor);
  useEffect(() => {
    const t = setTimeout(() => setV(valor), ms);
    return () => clearTimeout(t);
  }, [valor, ms]);
  return v;
}

type Resultado = { achados: Achados } | { grande: number };

export function Buscar() {
  const [params, setParams] = useSearchParams();
  const texto = params.toString();
  const c = useMemo(() => lerConsulta(new URLSearchParams(texto)), [texto]);
  const vista = VISTAS.find(([v]) => v === params.get("ver"))?.[0] ?? "lista";

  const mudar = useCallback(
    (novo: Partial<Consulta>) =>
      setParams(
        (atual) => {
          const p = escreverConsulta({ ...lerConsulta(atual), ...novo });
          const ver = atual.get("ver");
          if (ver) p.set("ver", ver);
          return p;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setParams],
  );
  const verComo = (ver: string) =>
    setParams(
      (atual) => {
        const p = new URLSearchParams(atual);
        p.set("ver", ver);
        return p;
      },
      { replace: true, preventScrollReset: true },
    );

  const base = useRecurso("base", async () => {
    const [br, lugares, cn, ks] = await Promise.all([brasil(), cidades(), cnae(), categorias()]);
    return { br, cidades: lugares, cnae: cn, categorias: ks, lugares: opcoesLugar(br, lugares), vendas: opcoesCategoria(ks) };
  });
  const dados = base.dados;
  const categoria = dados?.categorias.find((k) => k.id === c.vendo) ?? null;
  const publicos = useMemo(() => dados && opcoesPublico(dados.cnae, categoria), [dados, categoria]);

  const chave = escreverConsulta(c).toString();
  const [limite, setLimite] = useState<{ chave: string; bytes: number } | null>(null);
  const semAlvo = dados !== null && noEstadoInteiro(c) && !c.sub.length && !compradoresDe(c, dados.categorias).length;
  const permitido = limite?.chave === chave ? limite.bytes : undefined;
  const resultado = useRecurso<Resultado>(dados && !semAlvo ? `busca:${chave}:${permitido ?? ""}` : null, () =>
    buscar(c, permitido).then(
      (achados) => ({ achados }),
      (erro) => {
        if (erro instanceof BuscaGrande) return { grande: erro.bytes };
        throw erro;
      },
    ),
  );
  const achados = resultado.dados && "achados" in resultado.dados ? resultado.dados.achados : null;

  const { dados: bairros } = useRecurso(c.cidade !== null && c.area.tipo === "bairros" ? `nomes:${c.cidade}` : null, async () => {
    const e = await estado(c.uf);
    const i = e.ib.indexOf(c.cidade!);
    return i < 0 ? [] : (await municipio(e, i)).b.n;
  });

  const { dados: tipos } = useRecurso(c.sub.length ? "subtipos" : null, async () => (await subtipos()).subtipos);

  const conhecidos = minhaBase.usar();
  const clientes = useMemo(() => linhasDaMinhaBase(conhecidos, c.uf), [conhecidos, c.uf]);
  const lotes = carrinho.usar();
  const [filtros, setFiltros] = useState(false);
  const [ponto, setPonto] = useState<FichaDoPonto | null>(null);
  const [mapaPronto, setMapaPronto] = useState(vista === "mapa");
  useEffect(() => {
    // No computador o mapa fica ao lado da lista; no celular só é baixado quando a pessoa abre.
    if (vista === "mapa" || window.matchMedia("(min-width: 960px)").matches) setMapaPronto(true);
  }, [vista]);

  if (base.erro) {
    return (
      <div className="pagina">
        <h1>Buscar empresas</h1>
        <Falha mensagem="Não foi possível carregar os dados." aoTentar={base.tentarDeNovo} />
      </div>
    );
  }
  if (!dados || !publicos) {
    return (
      <div className="pagina">
        <h1 className="so-leitor">Buscar empresas</h1>
        <Carregando texto="Carregando a base" linhas={5} />
      </div>
    );
  }

  const lugar = nomeDoLugar(c, dados.cidades);
  const publico = nomeDoPublico(c, categoria, dados.cnae, tipos ?? []);
  const titulo = tituloDaBusca(publico, lugar, nomeDaArea(c, bairros ?? undefined));
  const nFiltros = filtrosLigados(c);
  const noCarrinho = quantasNoCarrinho(lotes);

  return (
    <div className="busca" data-ver={vista}>
      <div className="busca-filtros">
        <h1 className="so-leitor">Buscar empresas</h1>
        <Seletor
          rotulo="O que você vende"
          valor={c.vendo ?? ""}
          opcoes={dados.vendas}
          dica="Ex.: queijo, ração, cimento"
          aoEscolher={(v) => mudar({ vendo: v || null, setores: [], todos: false })}
        />
        <Seletor
          rotulo="Quem você procura"
          valor={c.setores[0] ?? (categoria?.compradores.length && !c.todos ? AUTOMATICO : TODOS)}
          opcoes={publicos}
          dica="Ex.: restaurante, farmácia, oficina"
          aoEscolher={(v) => mudar({ setores: v === AUTOMATICO || v === TODOS ? [] : [v], todos: v === TODOS })}
        />
        <Seletor
          rotulo="Onde"
          valor={c.cidade === null ? c.uf : String(c.cidade)}
          opcoes={dados.lugares}
          dica="Digite a cidade ou o estado"
          aoEscolher={(v) => {
            const i = dados.cidades.ib.indexOf(Number(v));
            mudar({ uf: i < 0 ? v : ufDaPosicao(dados.cidades.uf, i), cidade: i < 0 ? null : Number(v), area: { tipo: "tudo" } });
          }}
        />
        <button type="button" className="botao botao-claro" onClick={() => setFiltros(true)}>
          <Icone nome="filtro" />
          Filtros
          {nFiltros > 0 && <b className="contador">{nFiltros}</b>}
        </button>
        <div className="alternar" role="group" aria-label="Forma de ver">
          {VISTAS.map(([v, nome, icone]) => (
            <button key={v} type="button" aria-pressed={vista === v} data-vista={v} onClick={() => verComo(v)}>
              <Icone nome={icone} /> {nome}
            </button>
          ))}
        </div>
      </div>

      <section className="busca-lista" aria-label="Empresas" aria-busy={!resultado.dados && !resultado.erro}>
        {semAlvo ? (
          <Estado icone="mapa" titulo="Diga o que você vende ou escolha uma cidade">
            O estado inteiro, com todos os setores, é grande demais para uma lista. Com um dos dois, a busca já funciona.
          </Estado>
        ) : resultado.erro ? (
          <Falha mensagem="Não foi possível carregar as empresas." aoTentar={resultado.tentarDeNovo} />
        ) : !resultado.dados ? (
          <Carregando texto="Buscando empresas" linhas={6} />
        ) : achados ? (
          <Resultados
            c={c}
            achados={achados}
            titulo={titulo}
            clientes={clientes}
            temBase={conhecidos !== null}
            aoLimpar={() => mudar({ sub: [], contato: "", porte: [], idade: "", site: false, reputacao: false, semSancao: false, ei: false, area: { tipo: "tudo" } })}
            filtrada={nFiltros > 0 || c.area.tipo !== "tudo"}
          />
        ) : (
          <Grande
            c={c}
            titulo={titulo}
            bytes={"grande" in resultado.dados ? resultado.dados.grande : Infinity}
            aoBaixar={(bytes) => setLimite({ chave, bytes })}
          />
        )}
      </section>

      <section className="busca-mercado" aria-label="Mercado">
        <PainelDeMercado c={c} titulo={titulo} lugar={lugar} achados={achados} aoEscolherProduto={(v) => mudar({ vendo: v, setores: [], todos: false })} vendas={dados.vendas} />
      </section>

      <section className="busca-mapa" aria-label="Mapa">
        {mapaPronto ? (
          <Suspense fallback={<div className="mapa osso" />}>
            <Mapa consulta={c} achados={achados} clientes={clientes} mudar={mudar} aoVerPonto={setPonto} />
          </Suspense>
        ) : (
          <div className="mapa osso" />
        )}
        <p className="mapa-resumo">
          <strong>{achados ? empresas(achados.total) : "Escolha no mapa ou nos campos"}</strong>
          <button type="button" className="botao" onClick={() => verComo("lista")}>
            Ver lista
          </button>
        </p>
      </section>

      {noCarrinho > 0 && (
        <div className="barra-carrinho">
          <p>
            <strong>{creditos(lotes.reduce((s, l) => s + l.creditos, 0))}</strong>
            {empresas(noCarrinho)} no carrinho
          </p>
          <Link to="/carrinho" className="botao">
            Ver carrinho
          </Link>
        </div>
      )}

      <Filtros aberto={filtros} aoFechar={() => setFiltros(false)} c={c} mudar={mudar} achados={achados} />
      <Dialogo aberto={ponto !== null} titulo="Empresa no mapa" aoFechar={() => setPonto(null)}>
        {ponto && (
          <FichaDaEmpresa
            ficha={ponto}
            atividade={nomeDoSetor(dados.cnae, dados.cnae.subs[ponto.p.s]![0]) ?? "Atividade não informada"}
            cliente={ponto.uf === c.uf && Boolean(clientes?.has(ponto.p.l))}
            aoFechar={() => setPonto(null)}
          />
        )}
      </Dialogo>
    </div>
  );
}

function ufDaPosicao(ufs: Array<[string, number]>, i: number): string {
  let fim = 0;
  return ufs.find(([, n]) => i < (fim += n))![0];
}

function Grande({ c, titulo, bytes, aoBaixar }: { c: Consulta; titulo: string; bytes: number; aoBaixar: (bytes: number) => void }) {
  const { dados: total } = useRecurso(`total:${c.uf}:${c.cidade}:${c.todos || c.setores.join(",")}:${c.vendo}:${c.sub}`, async () => {
    const [e, ks] = await Promise.all([estado(c.uf), categorias()]);
    const { n } = await contarPorMunicipio(c.uf, compradoresDe(c, ks), c.sub);
    return c.cidade === null ? n.reduce((a, b) => a + b, 0) : n[e.ib.indexOf(c.cidade)]!;
  });
  const mb = Math.ceil(bytes / 1e6);
  return (
    <Estado
      icone="lista"
      titulo={total === null ? "É muita coisa para uma lista" : `${empresas(total)} em ${titulo}`}
      acao={
        Number.isFinite(bytes) && mb <= 60 ? (
          <button type="button" className="botao" onClick={() => aoBaixar(bytes)}>
            Abrir a lista ({mb} MB)
          </button>
        ) : undefined
      }
    >
      Para abrir uma lista leve, escolha quem você procura, uma cidade ou uma área no mapa. O número acima não usa os filtros.
    </Estado>
  );
}

const QUANTIDADES = [50, 200, 1000];

function Resultados({
  c,
  achados,
  titulo,
  clientes,
  temBase,
  filtrada,
  aoLimpar,
}: {
  c: Consulta;
  achados: Achados;
  titulo: string;
  clientes: ReadonlySet<number> | null;
  temBase: boolean;
  filtrada: boolean;
  aoLimpar: () => void;
}) {
  const compradas = useCompradas(c.uf);
  const lotes = carrinho.usar();
  const [nivel, setNivel] = useState<Nivel>("essencial");
  const [quantas, setQuantas] = useState<number>(QUANTIDADES[0]!);
  const [tirarClientes, setTirarClientes] = useState(true);

  const noCarrinho = useMemo(() => linhasNoCarrinho(lotes, c.uf), [lotes, c.uf]);
  const fora = useMemo(
    () => [compradas, noCarrinho, ...(tirarClientes && clientes ? [clientes] : [])],
    [compradas, noCarrinho, tirarClientes, clientes],
  );
  const cabem = MAX_EMPRESAS_POR_COMPRA - quantasNoCarrinho(lotes);
  const selecao = useMemo(() => selecionar(achados, Math.min(quantas, cabem), fora), [achados, quantas, cabem, fora]);
  const disponiveis = useMemo(() => selecionar(achados, Infinity, fora).linhas.length, [achados, fora]);
  const busca = escreverConsulta(c).toString();

  const { total } = achados;
  const adicionar = () => {
    const n = selecao.linhas.length;
    const preco = selecao.creditos[nivel];
    const entrou = carrinho.adicionar(montarLote({ uf: c.uf, nome: titulo, busca, nivel, creditos: preco }, selecao.linhas));
    avisar(entrou ? `${empresas(n)} no carrinho por ${creditos(preco)}.` : "O carrinho está cheio. Compre o que já escolheu e continue depois.");
  };

  return (
    <>
      <header className="resumo">
        <div>
          <h2 aria-live="polite">{empresas(total)}</h2>
          <p>{titulo}</p>
          <p className="apagado">
            {total > 0 && `${numero(achados.telefone)} com telefone, ${numero(achados.email)} com e-mail${achados.site ? `, ${numero(achados.site)} com site` : ""}. `}
            {achados.eiFora > 0 && `Fora da conta: ${plural(achados.eiFora, "empresário individual", "empresários individuais")}, que não têm contato.`}
          </p>
        </div>
        {total > 0 && <SalvarLista busca={busca} titulo={titulo} total={total} />}
      </header>

      {total === 0 ? (
        <Estado
          icone="buscar"
          titulo="Nenhuma empresa com essa combinação"
          acao={
            filtrada ? (
              <button type="button" className="botao" onClick={aoLimpar}>
                Limpar filtros e área
              </button>
            ) : undefined
          }
        >
          {filtrada ? "Tire algum filtro ou aumente a área." : "Tente uma cidade vizinha, o estado inteiro ou um setor mais amplo."}
        </Estado>
      ) : (
        <>
          <Amostra c={c} achados={achados} titulo={titulo} />
          <section className="cartao levar" aria-label="Levar para o carrinho">
            <h2>Levar para o carrinho</h2>
            <fieldset className="niveis">
              <legend>O que vem de cada empresa</legend>
              {NIVEIS.map((n) => (
                <label key={n.id} className="nivel">
                  <input type="radio" name="nivel" checked={nivel === n.id} onChange={() => setNivel(n.id)} />
                  <span>
                    <strong>{n.nome}</strong>
                    <b>{n.id === "essencial" ? "1 crédito" : n.id === "completo" ? "3 créditos" : "8 créditos"} por empresa</b>
                    <small>
                      {n.resumo}.
                      {n.id === "completo" && ` ${numero(selecao.comSite)} destas têm; as outras saem por 1.`}
                      {n.id === "vertical" && ` ${numero(selecao.comVertical)} destas têm; as outras saem pelo nível que tiverem.`}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset className="quantas">
              <legend>Quantas</legend>
              {QUANTIDADES.filter((q) => q < disponiveis).map((q) => (
                <button key={q} type="button" aria-pressed={quantas === q} onClick={() => setQuantas(q)}>
                  {numero(q)} melhores
                </button>
              ))}
              <button type="button" aria-pressed={quantas >= disponiveis || !QUANTIDADES.includes(quantas)} onClick={() => setQuantas(Infinity)}>
                {disponiveis > cabem ? `Máximo por compra (${numero(cabem)})` : `Todas (${numero(disponiveis)})`}
              </button>
            </fieldset>
            {clientes && clientes.size > 0 && (
              <label className="marcar">
                <input type="checkbox" checked={tirarClientes} onChange={(e) => setTirarClientes(e.target.checked)} />
                Deixar de fora quem já é meu cliente
              </label>
            )}
            {temBase && !clientes && (
              <p className="apagado">
                Sua base ainda não foi comparada neste estado. <Link to={`/minha-base?uf=${c.uf}`}>Comparar agora</Link>
              </p>
            )}
            <button type="button" className="botao botao-grande" disabled={!selecao.linhas.length} onClick={adicionar}>
              {selecao.linhas.length
                ? `Adicionar ${empresas(selecao.linhas.length)} por ${creditos(selecao.creditos[nivel])}`
                : disponiveis
                  ? "O carrinho está cheio"
                  : "Você já tem todas"}
            </button>
            <p className="apagado">
              As melhores são as de maior pontuação: contato próprio, endereço certo, empresa em atividade há mais tempo.{" "}
              {selecao.pulados > 0 && `${numero(selecao.pulados)} já são suas ou estão no carrinho e não contam.`}
            </p>
          </section>
        </>
      )}
    </>
  );
}

/** Cinco empresas com parte do nome escondida, para conferir se a busca é a que a pessoa quer. */
function Amostra({ c, achados, titulo }: { c: Consulta; achados: Achados; titulo: string }) {
  const linhas = useMemo(() => {
    const cinco: Array<{ linha: number; g: number; i: number }> = [];
    for (let k = 0; k < Math.min(5, achados.total); k++) {
      const g = achados.g[k]!;
      cinco.push({ linha: achados.grupos[g]!.seg.linha + achados.i[k]!, g, i: achados.i[k]! });
    }
    return cinco.sort((a, b) => a.linha - b.linha);
  }, [achados]);
  const pedido = useAssentado(
    `/api/previa?${new URLSearchParams({
      uf: c.uf,
      l: compactar(linhas.map((x) => x.linha)),
      q: titulo.slice(0, 90),
      total: String(achados.total),
      ...(c.setores.length === 1 && { dv: c.setores[0]!.slice(0, 2) }),
    })}`,
    700,
  );
  const { dados, erro, tentarDeNovo } = useRecurso(pedido, () => api<{ empresas: Previa[] }>(pedido));
  const { dados: apoio } = useRecurso(`apoio:${c.uf}`, async () => {
    const [e, cn] = await Promise.all([estado(c.uf), cnae()]);
    return { e, cn };
  });
  const nomes = new Map(dados?.empresas.map((p) => [p.linha, p]));

  return (
    <section aria-label="Exemplos">
      <h3>Exemplos do que você encontra</h3>
      {erro && <Falha mensagem="Não foi possível mostrar os exemplos." aoTentar={tentarDeNovo} />}
      <ul className="empresas">
        {linhas.map(({ linha, g, i }) => {
          const { seg, mun } = achados.grupos[g]!;
          const p = nomes.get(linha);
          if (dados && !p) return null;
          const b = seg.b[i]!;
          return (
            <li key={linha} className="empresa">
              <div className="empresa-texto">
                <h4>{p?.nome ?? <span className="osso osso-linha" />}</h4>
                <p>{apoio && nomeDoSetor(apoio.cn, apoio.cn.subs[seg.s[i]!]![0])}</p>
                <p className="apagado">
                  {[p?.rua, apoio?.e.nome[mun], `desde ${1900 + Math.floor(seg.ab[i]! / 12)}`].filter(Boolean).join(" · ")}
                </p>
                <ul className="etiquetas">
                  {Boolean(b & B.telefone) && (
                    <li>
                      <Icone nome="telefone" tamanho={14} /> Telefone
                    </li>
                  )}
                  {Boolean(b & B.email) && (
                    <li>
                      <Icone nome="email" tamanho={14} /> E-mail
                    </li>
                  )}
                  {Boolean(b & B.site) && <li>Site</li>}
                  <li className="etiqueta-fraca">Pontuação {seg.score[i]}</li>
                </ul>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="apagado">Nome completo, CNPJ e contatos aparecem depois da compra.</p>
    </section>
  );
}

function SalvarLista({ busca, titulo, total }: { busca: string; titulo: string; total: number }) {
  const [salva, setSalva] = useState("");
  const [enviando, setEnviando] = useState(false);
  const salvar = async () => {
    setEnviando(true);
    try {
      await api("/v1/listas", { nome: titulo.slice(0, 80), consulta: busca, total });
      setSalva(busca);
      avisar("Busca salva. Em Listas você vê as empresas novas de cada mês.");
    } catch (e) {
      avisar(mensagemDe(e));
    } finally {
      setEnviando(false);
    }
  };
  return salva === busca ? (
    <Link to="/listas" className="botao botao-marcado">
      <Icone nome="certo" /> Salva
    </Link>
  ) : (
    <button type="button" className="botao botao-claro" disabled={enviando} onClick={salvar}>
      Salvar busca
    </button>
  );
}

const PORTES = ["Porte não informado", "Microempresa", "Pequeno porte", "Médio ou grande porte"];
const PRECISAO: Record<number, string> = { 1: "no número certo", 2: "perto do número", 3: "no meio da rua" };

function FichaDaEmpresa({
  ficha: { p, uf },
  atividade,
  cliente,
  aoFechar,
}: {
  ficha: FichaDoPonto;
  atividade: string;
  cliente: boolean;
  aoFechar: () => void;
}) {
  const lotes = carrinho.usar();
  const compradas = useCompradas(uf);
  const ja = compradas.has(p.l) || linhasNoCarrinho(lotes, uf).has(p.l);
  const caminho = `/api/previa?${new URLSearchParams({ uf, l: compactar([p.l]) })}`;
  const { dados } = useRecurso(caminho, () => api<{ empresas: Previa[] }>(caminho));
  const nome = dados?.empresas[0]?.nome;
  return (
    <div className="ficha">
      <h3>{dados && !nome ? "Empresa fora da base" : (nome ?? "Carregando…")}</h3>
      <p>{atividade}</p>
      <p className="apagado">
        {PORTES[p.p]} · desde {p.a} · ponto {PRECISAO[p.n] ?? "aproximado"}
      </p>
      <ul className="etiquetas">
        {Boolean(p.f & 1) && <li>Telefone</li>}
        {Boolean(p.f & 2) && <li>E-mail</li>}
        {Boolean(p.f & 4) && <li>Site</li>}
        {!(p.f & 3) && <li className="etiqueta-fraca">Sem contato</li>}
        <li className="etiqueta-fraca">Pontuação {p.q}</li>
        {cliente && <li>Já é seu cliente</li>}
      </ul>
      <button
        type="button"
        className="botao botao-grande"
        disabled={ja || !nome}
        onClick={() => {
          carrinho.adicionar(montarLote({ uf, nome: `${atividade} no mapa`, busca: "", nivel: "essencial", creditos: 1 }, [p.l]));
          avisar("1 empresa no carrinho por 1 crédito.");
          aoFechar();
        }}
      >
        {compradas.has(p.l) ? "Já comprada" : ja ? "No carrinho" : "Adicionar por 1 crédito"}
      </button>
    </div>
  );
}

