import type { Consulta, Contato, Idade } from "../lib/consulta";
import { empresas } from "../lib/formato";
import type { Achados } from "../lib/busca";
import { Dialogo } from "./ui";

const CONTATOS: Array<[Contato, string]> = [
  ["", "Tanto faz"],
  ["algum", "Com telefone ou e-mail"],
  ["telefone", "Com telefone"],
  ["celular", "Com celular"],
  ["email", "Com e-mail"],
];
const IDADES: Array<[Idade, string]> = [
  ["", "Qualquer idade"],
  ["1m", "Aberta no último mês"],
  ["3m", "Aberta nos últimos 3 meses"],
  ["12m", "Aberta no último ano"],
  ["1a5", "De 1 a 5 anos"],
  ["5mais", "Mais de 5 anos"],
];
const PORTES: Array<[number, string]> = [
  [1, "Microempresa"],
  [2, "Pequeno porte"],
  [3, "Médio ou grande porte"],
  [0, "Porte não informado"],
];

export function Filtros({
  aberto,
  aoFechar,
  c,
  mudar,
  achados,
}: {
  aberto: boolean;
  aoFechar: () => void;
  c: Consulta;
  mudar: (novo: Partial<Consulta>) => void;
  achados: Achados | null;
}) {
  const extras: Array<[campo: "site" | "reputacao" | "semSancao" | "ei", nome: string, dica: string]> = [
    ["site", "Com site", "Endereço conferido no ar"],
    ["reputacao", "Com nota de clientes", "Nota pública em mapas ou sites de avaliação"],
    ["semSancao", "Sem dívida ativa nem sanção", "Listas da PGFN e do Portal da Transparência"],
    ["ei", "Incluir empresário individual", "Vem sem nome e sem contato, só com bairro e atividade"],
  ];
  return (
    <Dialogo aberto={aberto} titulo="Filtros" aoFechar={aoFechar}>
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
        <legend>Mais</legend>
        {extras.map(([campo, nome, dica]) => (
          <label key={campo} className="marcar">
            <input type="checkbox" checked={c[campo]} onChange={(e) => mudar({ [campo]: e.target.checked })} />
            <span>
              {nome}
              <small>{dica}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="dialogo-acoes">
        <button
          type="button"
          className="botao botao-claro"
          onClick={() => mudar({ sub: [], contato: "", idade: "", porte: [], site: false, reputacao: false, semSancao: false, ei: false })}
        >
          Limpar
        </button>
        <button type="button" className="botao" onClick={aoFechar}>
          {achados ? `Ver ${empresas(achados.total)}` : "Ver empresas"}
        </button>
      </div>
    </Dialogo>
  );
}
