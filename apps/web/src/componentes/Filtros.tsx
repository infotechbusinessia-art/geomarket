import { normalizar, opcoesDeSetor, nomeDoSetor, type Categoria, type Cnae, type SubtipoPublico } from "@infotech/core";
import { useMemo, useState } from "react";
import { contarTipos, type Achados } from "../lib/busca";
import { comEstesTipos, MAX_TIPOS, SEM_FILTROS, type Consulta, type Contato, type Idade } from "../lib/consulta";
import { empresas, numero } from "../lib/formato";
import { useRecurso } from "../lib/recurso";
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
  ["", "Qualquer idade"],
  ["1m", "Aberta no último mês"],
  ["3m", "Aberta nos últimos 3 meses"],
  ["12m", "Aberta no último ano"],
  ["1a5", "De 1 a 5 anos"],
  ["5mais", "Mais de 5 anos"],
];
export const PORTES: Array<[number, string]> = [
  [1, "Microempresa"],
  [2, "Pequeno porte"],
  [3, "Médio ou grande porte"],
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

export function CamposDeFiltro({ c, mudar, achados, cnae, categorias, tipos }: Props) {
  const setores = useMemo(
    () => opcoesDeSetor(cnae).map((s) => ({ valor: s.codigo, nome: s.nome, busca: `${s.apelidos} ${s.codigo}`, recuada: s.codigo.length > 2 })),
    [cnae],
  );
  return (
    <>
      {tipos.length > 0 && <Tipos c={c} mudar={mudar} achados={achados} cnae={cnae} categorias={categorias} tipos={tipos} />}
      <fieldset className="grupo">
        <legend>Setores (CNAE)</legend>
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
          opcoes={setores}
          dica="Ex.: restaurante, 5611, oficina"
          aoEscolher={(v) => mudar({ setores: [...new Set([...c.setores, v])], todos: false })}
        />
      </fieldset>
      <label className="grupo">
        Contato
        <select className="campo" value={c.contato} onChange={(e) => mudar({ contato: e.target.value as Contato })}>
          {CONTATOS.map(([v, nome]) => (
            <option key={v} value={v}>
              {nome}
            </option>
          ))}
        </select>
      </label>
      <label className="grupo">
        Tempo de empresa
        <select className="campo" value={c.idade} onChange={(e) => mudar({ idade: e.target.value as Idade })}>
          {IDADES.map(([v, nome]) => (
            <option key={v} value={v}>
              {nome}
            </option>
          ))}
        </select>
      </label>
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
      <fieldset className="grupo">
        <legend>Sinais</legend>
        {SINAIS.map(([campo, nome, dica]) => (
          <label key={campo} className="marcar">
            <input type="checkbox" checked={c[campo]} onChange={(e) => mudar({ [campo]: e.target.checked })} />
            <span>
              {nome}
              <small>{dica}</small>
            </span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

/** Tipo de negócio dentro do CNAE: "pizzaria" em vez de "restaurantes e similares". */
function Tipos({ c, mudar, achados, cnae, categorias, tipos }: Props) {
  const [texto, setTexto] = useState("");
  const [abertos, setAbertos] = useState<string[]>([]);
  const grupos = useMemo(() => [...new Set(tipos.map((t) => t.grupo))].map((g) => [g, tipos.filter((t) => t.grupo === g)] as const), [tipos]);
  const termos = normalizar(texto).split(" ").filter(Boolean);
  const achou = (t: SubtipoPublico) => {
    const alvo = ` ${normalizar(`${t.nome} ${t.grupo}`)}`;
    return termos.every((x) => alvo.includes(` ${x}`));
  };
  const visiveis = termos.length ? tipos.filter(achou) : tipos.filter((t) => abertos.includes(t.grupo));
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
    <fieldset className="grupo tipos">
      <legend>Tipo de negócio</legend>
      <input className="campo" type="search" placeholder="Ex.: pizzaria, pet shop" aria-label="Procurar tipo de negócio" value={texto} onChange={(e) => setTexto(e.target.value)} />
      {termos.length ? (
        <div className="tipos-achados">
          {visiveis.slice(0, 20).map(opcao)}
          {!visiveis.length && <p className="apagado">Nenhum tipo com “{texto}”.</p>}
        </div>
      ) : (
        grupos.map(([grupo, lista]) => {
          const ligados = lista.filter((t) => c.sub.includes(t.chave)).length;
          return (
            <details
              key={grupo}
              open={abertos.includes(grupo)}
              onToggle={(e) => {
                const aberto = e.currentTarget.open;
                setAbertos((a) => (aberto ? [...new Set([...a, grupo])] : a.filter((x) => x !== grupo)));
              }}
            >
              <summary>
                {grupo}
                {ligados > 0 && <b className="contador">{ligados}</b>}
              </summary>
              {abertos.includes(grupo) && lista.map(opcao)}
            </details>
          );
        })
      )}
      {achados && !c.sub.length && achados.semTipo > 0 && (
        <p className="apagado">
          {empresas(achados.semTipo)} desta busca {achados.semTipo === 1 ? "não tem" : "não têm"} tipo identificado e somem ao escolher um.
        </p>
      )}
    </fieldset>
  );
}

export function Filtros({ aberto, aoFechar, ...props }: Props & { aberto: boolean; aoFechar: () => void }) {
  return (
    <Dialogo aberto={aberto} titulo="Filtros" aoFechar={aoFechar}>
      <CamposDeFiltro {...props} />
      <div className="dialogo-acoes dialogo-fim">
        <button type="button" className="botao botao-claro" onClick={() => props.mudar(SEM_FILTROS)}>
          Limpar
        </button>
        <button type="button" className="botao" onClick={aoFechar}>
          {props.achados ? `Ver ${empresas(props.achados.total)}` : "Ver empresas"}
        </button>
      </div>
    </Dialogo>
  );
}
