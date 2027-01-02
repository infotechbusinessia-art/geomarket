import { compactar, NENHUM, nomeDoSetor, type Segmento } from "@infotech/core";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CartaoEmpresa, type Marca } from "../componentes/CartaoEmpresa";
import {
  AUTOMATICO,
  nomeDaArea,
  nomeDoLugar,
  nomeDoPublico,
  opcoesCategoria,
  lerBairro,
  opcoesDeBairro,
  opcoesLugar,
  opcoesPublico,
  tituloDaBusca,
  TODOS,
} from "../componentes/escolhas";
import { CamposDeFiltro, CONTATOS, Filtros, IDADES, PORTES, SINAIS } from "../componentes/Filtros";
import { Icone } from "../componentes/Icone";
import { Levar } from "../componentes/Levar";
import { ListaVirtual, MAX_NA_LISTA } from "../componentes/ListaVirtual";
import { PainelDeMercado } from "../componentes/PainelDeMercado";
import { escreverQuem, lerQuem, PaginaCheia, Perfil, type Quem } from "../componentes/Perfil";
import { Seletor } from "../componentes/Seletor";
import { avisar, Carregando, Dialogo, Estado, Falha, FiltroAtivo } from "../componentes/ui";
import { api, mensagemDe, type Previa } from "../lib/api";
import type { Ponto } from "../lib/area";
import { buscar, BuscaGrande, contarPorMunicipio, noEstadoInteiro, pontoDe, type Achados, type Contexto } from "../lib/busca";
import { contextoDe } from "../lib/busca";
import { compradoresDe, escreverConsulta, filtrosLigados, lerConsulta, SEM_FILTROS, type Consulta } from "../lib/consulta";
import { useCompradas } from "../lib/compradas";
import { ordenar, ORDENS, PORTE, type Ordem } from "../lib/ficha";
import { capitalizar, creditos, empresas, numero, plural } from "../lib/formato";
import { carrinho, linhasDaMinhaBase, linhasNoCarrinho, minhaBase, quantasNoCarrinho } from "../lib/guardado";
import { selecionar } from "../lib/lote";
import { useMidia } from "../lib/midia";
import { brasil, categorias, cidades, cnae, estado, municipio, subtipos } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import "../estilo/busca.css";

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
  const navegar = useNavigate();
  const { state } = useLocation();
  const texto = params.toString();
  const chave = escreverConsulta(lerConsulta(new URLSearchParams(texto))).toString();
  // Abrir uma empresa ou trocar de vista não é outra busca: a consulta só muda quando a chave muda.
  const c = useMemo(() => lerConsulta(new URLSearchParams(chave)), [chave]);
  const vista = VISTAS.find(([v]) => v === params.get("ver"))?.[0] ?? "lista";
  const quem = lerQuem(params.get("empresa"));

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
  /** O perfil entra no histórico: o voltar do celular fecha a gaveta antes de sair da busca. */
  const abrir = useCallback(
    (q: Quem) =>
      setParams(
        (atual) => {
          const p = new URLSearchParams(atual);
          p.set("empresa", escreverQuem(q));
          return p;
        },
        { preventScrollReset: true, state: { gaveta: true } },
      ),
    [setParams],
  );
  const fechar = () => {
    if (!params.has("empresa")) return;
    if ((state as { gaveta?: boolean } | null)?.gaveta) return navegar(-1);
    setParams(
      (atual) => {
        const p = new URLSearchParams(atual);
        p.delete("empresa");
        return p;
      },
      { replace: true, preventScrollReset: true },
    );
  };

  const base = useRecurso("base", async () => {
    const [br, lugares, cn, ks, st] = await Promise.all([brasil(), cidades(), cnae(), categorias(), subtipos()]);
    return { br, cidades: lugares, cnae: cn, categorias: ks, tipos: st.subtipos, lugares: opcoesLugar(br, lugares), vendas: opcoesCategoria(ks) };
  });
  const dados = base.dados;
  const categoria = dados?.categorias.find((k) => k.id === c.vendo) ?? null;
  const publicos = useMemo(() => dados && opcoesPublico(dados.cnae, categoria), [dados, categoria]);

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

  const { dados: bairros } = useRecurso(c.cidade !== null ? `nomes:${c.cidade}` : null, async () => {
    const e = await estado(c.uf);
    const i = e.ib.indexOf(c.cidade!);
    return i < 0 ? [] : (await municipio(e, i)).b.n;
  });

  const conhecidos = minhaBase.usar();
  const clientes = useMemo(() => linhasDaMinhaBase(conhecidos, c.uf), [conhecidos, c.uf]);
  const [filtros, setFiltros] = useState(false);
  const [editar, setEditar] = useState(false);
  const [destaque, setDestaque] = useState<Ponto | null>(null);
  /** Sobe quando o bairro é escolhido no "Onde": o mapa vai até ele. */
  const [pedidoDeEnquadrar, setPedidoDeEnquadrar] = useState(0);
  const comColuna = useMidia("(min-width: 1200px)");
  const ladoALado = useMidia("(min-width: 960px)");
  // No computador o mapa fica ao lado da lista; no celular só é baixado quando a pessoa abre.
  const [mapaPronto, setMapaPronto] = useState(false);
  useEffect(() => {
    if (vista === "mapa" || ladoALado) setMapaPronto(true);
  }, [vista, ladoALado]);

  const lugaresComBairros = useMemo(
    () => (dados && c.cidade !== null && bairros ? [...dados.lugares, ...opcoesDeBairro(c.uf, c.cidade, nomeDoLugar(c, dados.cidades).split(", ")[0] ?? "", bairros)] : dados?.lugares ?? []),
    [dados, bairros, c.uf, c.cidade],
  );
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
  const publico = nomeDoPublico(c, categoria, dados.cnae, dados.tipos);
  const area = nomeDaArea(c, bairros ?? undefined);
  const titulo = tituloDaBusca(publico, lugar, area);
  const nFiltros = filtrosLigados(c);
  const props = { c, mudar, achados, cnae: dados.cnae, categorias: dados.categorias, tipos: dados.tipos };

  const campos = (
    <>
      <Seletor
        rotulo="O que você vende"
        valor={c.vendo ?? ""}
        opcoes={dados.vendas}
        dica="Ex.: queijo, ração, cimento"
        aoEscolher={(v) => mudar({ vendo: v || null, setores: [], todos: false })}
      />
      <Seletor
        rotulo="Quem você procura"
        valor={c.setores.length > 1 ? "" : (c.setores[0] ?? (categoria?.compradores.length && !c.todos ? AUTOMATICO : TODOS))}
        vazio={plural(c.setores.length, "setor", "setores")}
        opcoes={publicos}
        dica="Ex.: restaurante, farmácia, oficina"
        aoEscolher={(v) => mudar({ setores: v === AUTOMATICO || v === TODOS ? [] : [v], todos: v === TODOS })}
      />
      <Seletor
        rotulo="Onde"
        valor={c.cidade === null ? c.uf : String(c.cidade)}
        opcoes={lugaresComBairros}
        dica="Digite a cidade, o estado ou o bairro"
        aoEscolher={(v) => {
          const bairro = lerBairro(v);
          if (bairro) {
            setPedidoDeEnquadrar((n) => n + 1);
            return mudar({ uf: bairro.uf, cidade: bairro.cidade, area: { tipo: "bairros", bi: [bairro.bi] } });
          }
          const i = dados.cidades.ib.indexOf(Number(v));
          mudar({ uf: i < 0 ? v : ufDaPosicao(dados.cidades.uf, i), cidade: i < 0 ? null : Number(v), area: { tipo: "tudo" } });
        }}
      />
    </>
  );

  return (
    <div className="busca" data-ver={vista}>
      <h1 className="so-leitor">Buscar empresas</h1>
      <div className="busca-topo">
        <div className="busca-campos">{campos}</div>
        <button type="button" className="busca-resumo" aria-haspopup="dialog" onClick={() => setEditar(true)}>
          <span>
            <strong>{publico}</strong>
            {[lugar, area].filter(Boolean).join(" · ")}
          </span>
          <Icone nome="editar" />
          <span className="so-leitor">Mudar a busca</span>
        </button>
        <div className="alternar" role="group" aria-label="Forma de ver">
          {VISTAS.map(([v, nome, icone]) => (
            <button key={v} type="button" aria-pressed={vista === v} data-vista={v} onClick={() => verComo(v)}>
              <Icone nome={icone} /> {nome}
            </button>
          ))}
        </div>
      </div>

      {comColuna && (
        <aside className="busca-coluna" aria-label="Filtros">
          <header>
            <h2>Filtros</h2>
            {nFiltros > 0 && (
              <button type="button" className="ligacao" onClick={() => mudar(SEM_FILTROS)}>
                Limpar ({nFiltros})
              </button>
            )}
          </header>
          <CamposDeFiltro {...props} />
        </aside>
      )}

      <section className="busca-lista" aria-label="Empresas" aria-busy={!semAlvo && !resultado.dados && !resultado.erro}>
        <Atalhos
          c={c}
          mudar={mudar}
          nomes={(s) => dados.tipos.find((t) => t.chave === s)?.nome ?? "Tipo que não existe nesta base"}
          area={area}
          nFiltros={nFiltros}
          aoAbrirFiltros={comColuna ? null : () => setFiltros(true)}
        />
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
            aoLimpar={() => mudar({ ...SEM_FILTROS, area: { tipo: "tudo" } })}
            filtrada={nFiltros > 0 || c.area.tipo !== "tudo"}
            aoAbrir={abrir}
            aoApontar={ladoALado ? setDestaque : null}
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

      <div className="busca-lado">
        <section className="busca-mapa" aria-label="Mapa">
          {mapaPronto ? (
            <Suspense fallback={<div className="mapa osso" />}>
              <Mapa consulta={c} achados={achados} clientes={clientes} mudar={mudar} aoVerPonto={abrir} destaque={destaque} enquadrarEm={pedidoDeEnquadrar} />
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
        <section className="busca-mercado" aria-label="Mercado">
          <PainelDeMercado c={c} titulo={titulo} lugar={lugar} achados={achados} aoEscolherProduto={(v) => mudar({ vendo: v, setores: [], todos: false })} vendas={dados.vendas} />
        </section>
      </div>

      <Filtros aberto={filtros && !comColuna} aoFechar={() => setFiltros(false)} {...props} />
      <Dialogo aberto={editar} titulo="Mudar a busca" aoFechar={() => setEditar(false)}>
        {campos}
        <button type="button" className="botao botao-grande" onClick={() => setEditar(false)}>
          {achados ? `Ver ${empresas(achados.total)}` : "Ver empresas"}
        </button>
      </Dialogo>
      <Dialogo aberto={quem !== null} titulo="Empresa" gaveta aoFechar={fechar}>
        {quem && (
          <>
            <Perfil key={escreverQuem(quem)} quem={quem} />
            <PaginaCheia quem={quem} />
          </>
        )}
      </Dialogo>
    </div>
  );
}

function ufDaPosicao(ufs: Array<[string, number]>, i: number): string {
  let fim = 0;
  return ufs.find(([, n]) => i < (fim += n))![0];
}

const RAPIDOS: Array<[nome: string, ligado: (c: Consulta) => boolean, novo: (ligar: boolean) => Partial<Consulta>]> = [
  ["Com celular", (c) => c.contato === "celular", (x) => ({ contato: x ? "celular" : "" })],
  ["Com site", (c) => c.site, (x) => ({ site: x })],
  ["Com cardápio", (c) => c.cardapio, (x) => ({ cardapio: x })],
  ["Abriu este mês", (c) => c.idade === "1m", (x) => ({ idade: x ? "1m" : "" })],
  ["Sem dívida ou sanção encontrada", (c) => c.semSancao, (x) => ({ semSancao: x })],
  ["Sem contato de contador", (c) => c.semContador, (x) => ({ semContador: x })],
];

/** Sinais que se ligam com um toque e, ao lado, os outros filtros em uso, que saem com um toque. */
function Atalhos({
  c,
  mudar,
  nomes,
  area,
  nFiltros,
  aoAbrirFiltros,
}: {
  c: Consulta;
  mudar: (novo: Partial<Consulta>) => void;
  nomes: (chave: string) => string;
  area: string | null;
  nFiltros: number;
  aoAbrirFiltros: (() => void) | null;
}) {
  const ligados: Array<[string, Partial<Consulta>]> = [
    ...c.sub.map((s): [string, Partial<Consulta>] => [nomes(s), { sub: c.sub.filter((x) => x !== s) }]),
    ...(area ? [[area, { area: { tipo: "tudo" } }] as [string, Partial<Consulta>]] : []),
    ...(c.contato && c.contato !== "celular" ? [[CONTATOS.find(([v]) => v === c.contato)![1], { contato: "" }] as [string, Partial<Consulta>]] : []),
    ...(c.idade && c.idade !== "1m" ? [[IDADES.find(([v]) => v === c.idade)![1], { idade: "" }] as [string, Partial<Consulta>]] : []),
    ...c.porte.map((x): [string, Partial<Consulta>] => [PORTES.find(([v]) => v === x)![1], { porte: c.porte.filter((y) => y !== x) }]),
    ...SINAIS.filter(([k]) => (k === "reputacao" || k === "ei") && c[k]).map(([k, nome]): [string, Partial<Consulta>] => [k === "ei" ? "Com empresário individual" : nome, { [k]: false }]),
  ];
  return (
    <div className="busca-atalhos">
      <div className="fichas fichas-rolagem" role="group" aria-label="Atalhos de filtro">
        {aoAbrirFiltros && (
          <button type="button" className="abrir-filtros" aria-haspopup="dialog" onClick={aoAbrirFiltros}>
            <Icone nome="filtro" tamanho={18} />
            Filtros
            {nFiltros > 0 && <b className="contador">{nFiltros}</b>}
          </button>
        )}
        {RAPIDOS.map(([nome, ligado, novo]) => (
          <button key={nome} type="button" aria-pressed={ligado(c)} onClick={() => mudar(novo(!ligado(c)))}>
            {nome}
          </button>
        ))}
      </div>
      {ligados.length > 0 && (
        <div className="fichas" role="group" aria-label="Filtros em uso">
          {ligados.map(([nome, novo]) => (
            <FiltroAtivo key={nome} nome={nome} aoTirar={() => mudar(novo)} />
          ))}
        </div>
      )}
    </div>
  );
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
/** Altura de cada empresa na lista, em rem, já com o espaço até a próxima. */
const ALTURA = 8.5;
const NENHUMA: ReadonlySet<number> = new Set();

function Resultados({
  c,
  achados,
  titulo,
  clientes,
  temBase,
  filtrada,
  aoLimpar,
  aoAbrir,
  aoApontar,
}: {
  c: Consulta;
  achados: Achados;
  titulo: string;
  clientes: ReadonlySet<number> | null;
  temBase: boolean;
  filtrada: boolean;
  aoLimpar: () => void;
  aoAbrir: (q: Quem) => void;
  aoApontar: ((p: Ponto | null) => void) | null;
}) {
  const compradas = useCompradas(c.uf);
  const lotes = carrinho.usar();
  const [ordem, setOrdem] = useState<Ordem>("nota");
  const [escolhidas, setEscolhidas] = useState<ReadonlySet<number>>(NENHUMA);
  const [levando, setLevando] = useState(false);
  // O número da linha só vale dentro da UF.
  useEffect(() => setEscolhidas(NENHUMA), [c.uf]);

  const noCarrinho = useMemo(() => linhasNoCarrinho(lotes, c.uf), [lotes, c.uf]);
  const fora = useMemo(() => [compradas, noCarrinho], [compradas, noCarrinho]);
  const disponiveis = useMemo(() => selecionar(achados, Infinity, fora).linhas.length, [achados, fora]);
  const posicoes = useMemo(() => ordenar(achados, ordem), [achados, ordem]);
  const s = useMemo(() => (escolhidas.size ? selecionar(achados, Infinity, fora, escolhidas) : null), [achados, fora, escolhidas]);
  const busca = escreverConsulta(c).toString();
  const { total } = achados;

  const { dados: apoio } = useRecurso(`apoio:${c.uf}:${c.cidade}`, async () => {
    const ctx = await contextoDe(c.uf);
    const i = c.cidade === null ? -1 : ctx.estado.ib.indexOf(c.cidade);
    // Nome do bairro só em busca por cidade: no estado seria um arquivo por município à vista.
    return { ctx, nomes: i < 0 ? null : { mun: i, bairros: (await municipio(ctx.estado, i)).b.n } };
  });
  const [faixa, setFaixa] = useState<[number, number]>([0, 12]);
  const aoFaixa = useCallback((de: number, ate: number) => setFaixa((f) => (f[0] === de && f[1] === ate ? f : [de, ate])), []);
  // Empresas à vista, na ordem da lista: o admin e quem já comprou veem o nome delas sem máscara.
  const aVista = useMemo(() => {
    const linhas: number[] = [];
    for (let k = faixa[0]; k < Math.min(faixa[1], achados.total); k++) {
      const p = posicoes ? posicoes[k]! : k;
      linhas.push(achados.grupos[achados.g[p]!]!.seg.linha + achados.i[p]!);
    }
    return linhas;
  }, [faixa, achados, posicoes]);
  const parciais = useNomes(c, achados, titulo, aVista, compradas.size > 0);

  const mostrarNoMapa = useRef(aoApontar);
  mostrarNoMapa.current = aoApontar;
  const apontar = useCallback(
    (k: number | null) => {
      if (!apoio || !mostrarNoMapa.current) return;
      if (k === null) return mostrarNoMapa.current(null);
      const p = posicoes ? posicoes[k]! : k;
      mostrarNoMapa.current(pontoDe(apoio.ctx.estado, achados.grupos[achados.g[p]!]!, achados.i[p]!));
    },
    [apoio, achados, posicoes],
  );
  const alternar = useCallback(
    (linha: number) =>
      setEscolhidas((e) => {
        const n = new Set(e);
        if (!n.delete(linha)) n.add(linha);
        return n;
      }),
    [],
  );
  const abrir = useCallback(
    (linha: number, seg: Segmento) => {
      const g = achados.grupos.find((x) => x.seg === seg);
      if (g && apoio) aoAbrir({ uf: c.uf, cidade: apoio.ctx.estado.ib[g.mun]!, linha });
    },
    [achados, apoio, aoAbrir, c.uf],
  );

  const melhores = (q: number) => setEscolhidas(new Set(selecionar(achados, q, clientes ? [...fora, clientes] : fora).linhas));
  const nEscolhidas = s?.linhas.length ?? 0;

  return (
    <>
      <header className="resumo">
        <div>
          <h2 aria-live="polite">{empresas(total)}</h2>
          <p className="resumo-titulo">{titulo}</p>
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
          <div className="lista-topo">
            <div className="fichas fichas-rolagem" role="group" aria-label="Escolher empresas">
              <span className="apagado">Escolher</span>
              {QUANTIDADES.filter((q) => q < disponiveis).map((q) => (
                <button key={q} type="button" onClick={() => melhores(q)}>
                  {numero(q)} melhores
                </button>
              ))}
              <button type="button" disabled={!disponiveis} onClick={() => melhores(Infinity)}>
                {disponiveis ? `Todas (${numero(disponiveis)})` : "Você já tem todas"}
              </button>
              {escolhidas.size > 0 && (
                <button type="button" onClick={() => setEscolhidas(NENHUMA)}>
                  Nenhuma
                </button>
              )}
            </div>
            <label>
              <span className="so-leitor">Ordenar por</span>
              <select className="campo" value={ordem} onChange={(e) => setOrdem(e.target.value as Ordem)}>
                {ORDENS.map(([v, nome]) => (
                  <option key={v} value={v}>
                    {nome}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {nEscolhidas > 0 ? (
            <div className="barra-acao" role="region" aria-label="Empresas escolhidas">
              <p>
                <strong>{plural(nEscolhidas, "escolhida", "escolhidas")}</strong>
                {creditos(s!.creditos.essencial)} no Essencial
              </p>
              <span className="acoes">
                <button type="button" className="botao" onClick={() => setLevando(true)}>
                  Levar
                </button>
              </span>
            </div>
          ) : (
            <BarraDoCarrinho />
          )}

          <ListaVirtual
            total={total}
            altura={ALTURA}
            rotulo={titulo}
            aoFaixa={aoFaixa}
            desenhar={(k, topo, altura, de) => {
              const p = posicoes ? posicoes[k]! : k;
              const g = achados.grupos[achados.g[p]!]!;
              const i = achados.i[p]!;
              const linha = g.seg.linha + i;
              const marca: Marca = compradas.has(linha) ? "comprada" : noCarrinho.has(linha) ? "carrinho" : clientes?.has(linha) ? "cliente" : null;
              return (
                <CartaoEmpresa
                  key={linha}
                  k={k}
                  de={de}
                  topo={topo}
                  altura={altura}
                  seg={g.seg}
                  i={i}
                  marca={marca}
                  escolhida={escolhidas.has(linha)}
                  {...textosDe(apoio, g.mun, g.seg, i, parciais.get(linha)?.nome)}
                  aoEscolher={alternar}
                  aoAbrir={abrir}
                  aoApontar={apontar}
                  previa={parciais.get(linha)}
                />
              );
            }}
          />
          {total > MAX_NA_LISTA && (
            <p className="nota">A lista mostra as primeiras {numero(MAX_NA_LISTA)}. Use os filtros para chegar às outras; “Todas” conta todas elas.</p>
          )}
          <p className="apagado">
            Nome completo, CNPJ e contatos aparecem depois da compra. As melhores são as de maior pontuação: contato próprio, endereço certo,
            empresa em atividade há mais tempo.
            {temBase && !clientes && (
              <>
                {" "}
                Sua base ainda não foi comparada neste estado. <Link to={`/minha-base?uf=${c.uf}`}>Comparar agora</Link>
              </>
            )}
          </p>
          <Levar
            aberto={levando}
            achados={achados}
            escolhidas={escolhidas}
            fora={fora}
            clientes={clientes}
            titulo={titulo}
            busca={busca}
            aoFechar={() => setLevando(false)}
            aoLevar={() => {
              setLevando(false);
              setEscolhidas(NENHUMA);
            }}
          />
        </>
      )}
    </>
  );
}

function BarraDoCarrinho() {
  const lotes = carrinho.usar();
  const n = quantasNoCarrinho(lotes);
  if (!n) return null;
  return (
    <div className="barra-acao" role="region" aria-label="Carrinho">
      <p>
        <strong>{empresas(n)} no carrinho</strong>
        até {creditos(lotes.reduce((s, l) => s + l.creditos, 0))}
      </p>
      <Link to="/carrinho" className="botao">
        Ver carrinho
      </Link>
    </div>
  );
}

function textosDe(apoio: { ctx: Contexto; nomes: { mun: number; bairros: string[] } | null } | null, mun: number, seg: Segmento, i: number, nome: string | undefined) {
  if (!apoio) return { titulo: "…", detalhe: "", lugar: "" };
  const { ctx, nomes } = apoio;
  const tipo = seg.t[i] ? ctx.subtipos.find((t) => t.id === seg.t[i])?.nome : undefined;
  const atividade = nomeDoSetor(ctx.cnae, ctx.cnae.subs[seg.s[i]!]![0]) ?? "Atividade não informada";
  const bi = seg.bi[i]!;
  const bairro = nomes?.mun === mun && bi !== NENHUM ? nomes.bairros[bi] : null;
  const ano = seg.ab[i]! ? `desde ${1900 + Math.floor(seg.ab[i]! / 12)}` : null;
  return {
    titulo: nome ?? tipo ?? atividade,
    detalhe: nome ? (tipo ?? atividade) : tipo ? atividade : PORTE[seg.a[i]! & 3]!,
    lugar: [bairro && capitalizar(bairro), nomes ? null : ctx.estado.nome[mun], ano].filter(Boolean).join(" · "),
  };
}

/** Parte do nome das cinco melhores, para conferir se a busca é a que a pessoa quer. O pedido também registra a busca. */
function useNomes(
  c: Consulta,
  achados: Achados,
  titulo: string,
  aVista: number[],
  temCompradas: boolean,
): ReadonlyMap<number, Previa> {
  const [admin, setAdmin] = useState(false);
  const linhas = useMemo(() => {
    const cinco: number[] = [];
    for (let k = 0; k < Math.min(5, achados.total); k++) cinco.push(achados.grupos[achados.g[k]!]!.seg.linha + achados.i[k]!);
    // Só o admin e quem tem compras pedem as empresas à vista; o servidor limita a 60 por pedido.
    const todas = admin || temCompradas ? [...cinco, ...aVista.slice(0, 60)] : cinco;
    return [...new Set(todas)].sort((a, b) => a - b);
  }, [achados, aVista, admin, temCompradas]);
  const pedido = useAssentado(
    `/api/previa?${new URLSearchParams({
      uf: c.uf,
      l: compactar(linhas),
      q: titulo.slice(0, 90),
      total: String(achados.total),
      ...(c.setores.length === 1 && { dv: c.setores[0]!.slice(0, 2) }),
    })}`,
    700,
  );
  // Busca vazia também é registrada: mostra ao admin o que os clientes procuram e a base não tem.
  const { dados } = useRecurso(pedido, () => api<{ empresas: Previa[]; admin?: boolean }>(pedido));
  useEffect(() => {
    if (dados?.admin) setAdmin(true);
  }, [dados]);
  // Guarda os nomes já recebidos: ao rolar, as empresas que saíram da tela não voltam ao título genérico.
  const guardados = useRef(new Map<number, Previa>());
  const ufGuardada = useRef(c.uf);
  return useMemo(() => {
    // O número da linha só vale dentro da UF.
    if (ufGuardada.current !== c.uf) {
      guardados.current = new Map();
      ufGuardada.current = c.uf;
    }
    for (const p of dados?.empresas ?? []) guardados.current.set(p.linha, p);
    return new Map(guardados.current);
  }, [dados, c.uf]);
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
