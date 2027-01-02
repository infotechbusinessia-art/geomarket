import { normalizar, opcoesDeSetor, nomeDoSetor, type Categoria, type Cnae, type SubtipoPublico } from "@infotech/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { contarTipos, type Achados } from "../lib/busca";
import { comEstesTipos, filtrosLigados, MAX_TIPOS, SEM_FILTROS, type Consulta, type Contato, type FaixaScore, type Idade, type NaturezaFiltro, type RegimeSimples, type TipoUnidade } from "../lib/consulta";
import { empresas, numero } from "../lib/formato";
import { useRecurso } from "../lib/recurso";
import { Icone } from "./Icone";
import { Seletor } from "./Seletor";
import { avisar, Dialogo, FiltroAtivo } from "./ui";

export const CONTATOS: Array<[Contato, string]> = [
  ["", "Tanto faz"],
  ["algum", "Com telefone ou e-mail"],
  ["telefone", "Com telefone"],
  ["celular", "Com celular"],
  ["email", "Com e-mail"],
];
export const IDADES: Array<[Idade, string]> = [
  ["", "Qualquer tempo"],
  ["1m", "Menos de 1 mês"],
  ["3m", "Menos de 3 meses"],
  ["12m", "Menos de 1 ano"],
  ["1a3", "1 a 3 anos"],
  ["3a5", "3 a 5 anos"],
  ["5a10", "5 a 10 anos"],
  ["10mais", "Mais de 10 anos"],
];
export const REGIMES: Array<[RegimeSimples, string]> = [
  ["", "Qualquer regime"],
  ["sim", "Optante pelo Simples Nacional"],
  ["nao", "Não optante pelo Simples"],
];
export const UNIDADES: Array<[TipoUnidade, string]> = [
  ["", "Matriz e filiais"],
  ["matriz", "Somente matriz"],
  ["filial", "Somente filiais"],
];
export const FAIXAS_SCORE: Array<[FaixaScore, string]> = [
  ["", "Qualquer pontuação"],
  ["excelente", "Excelente (80 a 100)"],
  ["boa", "Boa (60 a 79)"],
  ["regular", "Regular (40 a 59)"],
  ["fraca", "Fraca (abaixo de 40)"],
];
export const NATUREZAS: Array<[NaturezaFiltro, string]> = [
  ["", "Empresas PJ (LTDA, S/A, SLU...)"],
  ["todos", "PJ + Empresário Individual (2135)"],
  ["ei", "Somente Empresário Individual (2135)"],
];
export const PORTES: Array<[number, string]> = [
  [1, "Microempresa (ME)"],
  [2, "Empresa de Pequeno Porte (EPP)"],
  [3, "Demais (médio / grande porte)"],
  [0, "Porte não informado"],
];
export const SINAIS: Array<[campo: "site" | "cardapio" | "reputacao" | "semSancao" | "semContador" | "ei", nome: string, dica: string]> = [
  ["site", "Com site", "Endereço conferido no ar"],
  ["cardapio", "Com cardápio ou produtos", "Lido do site da própria empresa"],
  ["reputacao", "Com nota de clientes", "Nota pública em mapas ou sites de avaliação"],
  ["semSancao", "Sem dívida ou sanção encontrada", "Não achamos nas listas da PGFN e da Transparência. Parte ainda não foi verificada"],
  ["semContador", "Sem contato de contador", "Tira telefone e e-mail repetidos em muitas empresas"],
  ["ei", "Incluir empresário individual", "Vem sem nome e sem contato, só com bairro e atividade"],
];

type Props = {
  c: Consulta;
  mudar: (novo: Partial<Consulta>) => void;
  achados: Achados | null;
  cnae: Cnae;
  categorias: Categoria[];
  tipos: SubtipoPublico[];
};

/** Um bloco de filtros que abre e fecha. O número mostra quantos estão ligados ali, mesmo com ele fechado. */
function Grupo({ titulo, ligados, inicial = false, children }: { titulo: string; ligados: number; inicial?: boolean; children: ReactNode }) {
  const [aberto, setAberto] = useState(inicial || ligados > 0);
  return (
    <details className="filtro-grupo" open={aberto} onToggle={(e) => setAberto(e.currentTarget.open)}>
      <summary>
        {titulo}
        {ligados > 0 && (
          <b className="contador">
            {ligados}
            <span className="so-leitor"> em uso</span>
          </b>
        )}
      </summary>
      <div className="filtro-grupo-corpo">{children}</div>
    </details>
  );
}

const quantos = (...valores: unknown[]) => valores.filter(Boolean).length;

export function CamposDeFiltro({ c, mudar, achados, cnae, categorias, tipos }: Props) {
  const setores = useMemo(
    () => opcoesDeSetor(cnae).map((s) => ({ valor: s.codigo, nome: s.nome, busca: `${s.apelidos} ${s.codigo}`, recuada: s.codigo.length > 2 })),
    [cnae],
  );
  const sinais = (...campos: Array<(typeof SINAIS)[number][0]>) =>
    SINAIS.filter(([campo]) => campos.includes(campo)).map(([campo, nome, dica]) => (
      <label key={campo} className="marcar">
        <input type="checkbox" checked={c[campo]} onChange={(e) => mudar({ [campo]: e.target.checked })} />
        <span>
          {nome}
          <small>{dica}</small>
        </span>
      </label>
    ));
  return (
    <div className="filtros">
      <Grupo titulo="Tipo de negócio" ligados={c.sub.length + c.setores.length} inicial>
        {tipos.length > 0 && <Tipos c={c} mudar={mudar} achados={achados} cnae={cnae} categorias={categorias} tipos={tipos} />}
        <fieldset className="grupo">
          <legend>Atividade (CNAE)</legend>
          {c.setores.length > 0 && (
            <div className="fichas">
              {c.setores.map((s) => (
                <FiltroAtivo key={s} nome={nomeDoSetor(cnae, s) ?? s} aoTirar={() => mudar({ setores: c.setores.filter((x) => x !== s) })} />
              ))}
            </div>
          )}
          <Seletor
            rotulo={c.setores.length ? "Somar outro setor" : "Escolher setor"}
            valor=""
            vazio="Seção, divisão ou subclasse"
            opcoes={setores}
            dica="Ex.: seção I, 56, 5611, restaurante, oficina"
            aoEscolher={(v) => mudar({ setores: [...new Set([...c.setores, v])], todos: false })}
          />
        </fieldset>
      </Grupo>

      <Grupo titulo="Contato e presença digital" ligados={quantos(c.contato, c.site, c.cardapio, c.reputacao, c.semContador)} inicial>
        <Escolha rotulo="Contato" valor={c.contato} opcoes={CONTATOS} aoMudar={(contato) => mudar({ contato })} />
        <div>{sinais("site", "cardapio", "reputacao", "semContador")}</div>
      </Grupo>

      <Grupo titulo="Perfil da empresa" ligados={quantos(c.idade, c.simples, c.unidade, c.natureza, c.ei && !c.natureza) + c.porte.length}>
        <Escolha rotulo="Tempo de empresa" valor={c.idade} opcoes={IDADES} aoMudar={(idade) => mudar({ idade })} />
        <fieldset className="grupo">
          <legend>Porte</legend>
          {PORTES.map(([v, nome]) => (
            <label key={v} className="marcar">
              <input
                type="checkbox"
                checked={c.porte.includes(v)}
                onChange={(e) => mudar({ porte: e.target.checked ? [...c.porte, v].sort() : c.porte.filter((x) => x !== v) })}
              />
              {nome}
            </label>
          ))}
        </fieldset>
        <Escolha rotulo="Regime tributário (Simples Nacional)" valor={c.simples} opcoes={REGIMES} aoMudar={(simples) => mudar({ simples })} />
        <Escolha rotulo="Tipo de unidade" valor={c.unidade} opcoes={UNIDADES} aoMudar={(unidade) => mudar({ unidade })} />
        <Escolha
          rotulo="Natureza jurídica"
          valor={c.natureza}
          opcoes={NATUREZAS}
          aoMudar={(natureza) => mudar({ natureza, ei: natureza === "todos" || natureza === "ei" })}
        />
        <div>{sinais("ei")}</div>
      </Grupo>

      <Grupo titulo="Pontuação e risco" ligados={quantos(c.faixaNota, c.semSancao)}>
        <Escolha rotulo="Faixa de pontuação do lead" valor={c.faixaNota} opcoes={FAIXAS_SCORE} aoMudar={(faixaNota) => mudar({ faixaNota })} />
        <div>{sinais("semSancao")}</div>
      </Grupo>
    </div>
  );
}

function Escolha<T extends string>({ rotulo, valor, opcoes, aoMudar }: { rotulo: string; valor: T; opcoes: Array<[T, string]>; aoMudar: (v: T) => void }) {
  return (
    <label className="grupo">
      {rotulo}
      <select className="campo" value={valor} onChange={(e) => aoMudar(e.target.value as T)}>
        {opcoes.map(([v, nome]) => (
          <option key={v} value={v}>
            {nome}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Tipo de negócio dentro do CNAE: "pizzaria" em vez de "restaurantes e similares". */
function Tipos({ c, mudar, achados, cnae, categorias, tipos }: Props) {
  const [texto, setTexto] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);
  const grupos = useMemo(() => [...new Set(tipos.map((t) => t.grupo))].map((g) => [g, tipos.filter((t) => t.grupo === g)] as const), [tipos]);
  const termos = normalizar(texto).split(" ").filter(Boolean);
  const achou = (t: SubtipoPublico) => {
    const alvo = ` ${normalizar(`${t.nome} ${t.grupo}`)}`;
    return termos.every((x) => alvo.includes(` ${x}`));
  };
  const visiveis = termos.length ? tipos.filter(achou) : tipos.filter((t) => t.grupo === aberto);
  const divisoes = [...new Set(visiveis.flatMap((t) => t.cnaes.map((x) => Number(x.slice(0, 2)))))].sort((a, b) => a - b);
  // As contagens vêm do mesmo índice que a busca usa e só são baixadas para o grupo aberto.
  const { dados: n } = useRecurso(divisoes.length ? `tipos:${c.uf}:${c.cidade}:${divisoes}` : null, () => contarTipos(c.uf, c.cidade, divisoes));

  const alternar = (chave: string) => {
    const sub = c.sub.includes(chave) ? c.sub.filter((x) => x !== chave) : [...c.sub, chave];
    if (sub.length > MAX_TIPOS) return avisar(`Escolha até ${MAX_TIPOS} tipos. Para mais que isso, use o setor.`);
    const novo = comEstesTipos(c, sub, categorias, tipos, cnae);
    if (novo.todos && !c.todos) avisar("Este tipo não está entre os setores escolhidos. A busca passou a valer para todos.");
    mudar(novo);
  };
  const opcao = (t: SubtipoPublico) => (
    <label key={t.id} className="marcar">
      <input type="checkbox" checked={c.sub.includes(t.chave)} onChange={() => alternar(t.chave)} />
      <span className="marcar-conta">
        {t.nome}
        <small>{n ? numero(n.get(t.id) ?? 0) : "…"}</small>
      </span>
    </label>
  );

  return (
    <div className="tipos" role="group" aria-label="Tipo de negócio">
      <input className="campo" type="search" placeholder="Ex.: pizzaria, pet shop" aria-label="Procurar tipo de negócio" value={texto} onChange={(e) => setTexto(e.target.value)} />
      {termos.length ? (
        <div className="tipos-achados">
          {visiveis.slice(0, 20).map(opcao)}
          {!visiveis.length && <p className="apagado">Nenhum tipo com “{texto}”.</p>}
        </div>
      ) : (
        <>
          <div className="fichas tipos-grupos">
            {grupos.map(([grupo, lista]) => {
              const ligados = lista.filter((t) => c.sub.includes(t.chave)).length;
              return (
                <button key={grupo} type="button" aria-expanded={aberto === grupo} onClick={() => setAberto(aberto === grupo ? null : grupo)}>
                  {grupo}
                  {ligados > 0 && <b className="contador">{ligados}</b>}
                </button>
              );
            })}
          </div>
          {aberto && (
            <div className="tipos-achados" role="group" aria-label={aberto}>
              <strong>{aberto}</strong>
              {visiveis.map(opcao)}
            </div>
          )}
        </>
      )}
      {achados && !c.sub.length && achados.semTipo > 0 && (
        <p className="apagado">
          {empresas(achados.semTipo)} desta busca {achados.semTipo === 1 ? "não tem" : "não têm"} tipo identificado e somem ao escolher um.
        </p>
      )}
    </div>
  );
}

type PropsDoPainel = Props & { aberto: boolean; aoFechar: () => void };

function Acoes({ c, mudar, achados, aoFechar }: PropsDoPainel) {
  const n = filtrosLigados(c);
  return (
    <div className="dialogo-acoes dialogo-fim">
      <button type="button" className="botao botao-claro" disabled={!n} onClick={() => mudar(SEM_FILTROS)}>
        Limpar{n > 0 && ` (${n})`}
      </button>
      <button type="button" className="botao" onClick={aoFechar}>
        {achados ? `Ver ${empresas(achados.total)}` : "Ver empresas"}
      </button>
    </div>
  );
}

/** No celular, os filtros sobem numa folha por cima do mapa. */
export function Filtros(props: PropsDoPainel) {
  return (
    <Dialogo aberto={props.aberto} titulo="Filtros" aoFechar={props.aoFechar}>
      <CamposDeFiltro {...props} />
      <Acoes {...props} />
    </Dialogo>
  );
}

/** No computador, ocupam o lugar da lista: o mapa continua à vista e muda a cada escolha. */
export function PainelDeFiltros(props: PropsDoPainel) {
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus({ preventScroll: true }), []);
  return (
    <section
      id="painel-filtros"
      className="busca-filtros"
      aria-label="Filtros"
      onKeyDown={(e) => {
        // Esc dentro de uma lista aberta (Seletor) fecha só a lista.
        if (e.key === "Escape" && !(e.target as HTMLElement).closest("dialog")) props.aoFechar();
      }}
    >
      <header className="painel-topo">
        <h2 ref={titulo} tabIndex={-1}>
          Filtros
        </h2>
        <button type="button" className="botao-icone" aria-label="Fechar filtros" onClick={props.aoFechar}>
          <Icone nome="fechar" />
        </button>
      </header>
      <CamposDeFiltro {...props} />
      <Acoes {...props} />
    </section>
  );
}
