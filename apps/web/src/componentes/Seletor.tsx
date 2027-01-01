import { normalizar } from "@infotech/core";
import { useMemo, useState } from "react";
import { numero } from "../lib/formato";
import { Icone } from "./Icone";
import { avisar, Dialogo } from "./ui";

export type Opcao = {
  valor: string;
  nome: string;
  /** Texto extra considerado na busca, como nomes populares. */
  busca?: string;
  quantidade?: number;
  recuada?: boolean;
};

const VISIVEIS = 60;

/** Campo que abre uma lista pesquisável em tela cheia no celular. */
export function Seletor({
  rotulo,
  valor,
  opcoes,
  dica,
  aoEscolher,
  descobrir,
  vazio = "Escolher",
}: {
  rotulo: string;
  valor: string;
  opcoes: Opcao[];
  dica: string;
  aoEscolher: (valor: string) => void;
  /** Para o texto que não está na lista: devolve o valor mais próximo. */
  descobrir?: (texto: string) => Promise<string | null>;
  /** O que aparece quando o valor não está na lista. */
  vazio?: string;
}) {
  const [procurando, setProcurando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const atual = opcoes.find((o) => o.valor === valor);

  const achadas = useMemo(() => {
    const termos = normalizar(texto).split(" ").filter(Boolean);
    if (!termos.length) return opcoes;
    return opcoes.filter((o) => {
      const alvo = ` ${normalizar(`${o.nome} ${o.busca ?? ""}`)}`;
      return termos.every((t) => alvo.includes(` ${t}`));
    });
  }, [opcoes, texto]);

  const fechar = () => {
    setAberto(false);
    setTexto("");
  };

  return (
    <>
      <button type="button" className="seletor" aria-haspopup="dialog" onClick={() => setAberto(true)}>
        <span className="seletor-rotulo">{rotulo}</span>
        <span className="seletor-valor">{atual?.nome ?? vazio}</span>
        <Icone nome="baixo" />
      </button>
      <Dialogo aberto={aberto} titulo={rotulo} aoFechar={fechar}>
        <input
          className="campo"
          type="search"
          autoFocus
          placeholder={dica}
          aria-label={`Procurar ${rotulo.toLowerCase()}`}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <ul className="opcoes">
          {achadas.slice(0, VISIVEIS).map((o) => (
            <li key={o.valor}>
              <button
                type="button"
                className={`opcao${o.recuada ? " opcao-recuada" : ""}`}
                aria-current={o.valor === valor}
                onClick={() => {
                  aoEscolher(o.valor);
                  fechar();
                }}
              >
                <span>{o.nome}</span>
                {o.quantidade !== undefined && <small>{numero(o.quantidade)}</small>}
              </button>
            </li>
          ))}
        </ul>
        {!achadas.length && <p className="apagado">Nada encontrado com “{texto}”.</p>}
        {!achadas.length && descobrir && (
          <button
            type="button"
            className="botao"
            disabled={procurando}
            onClick={async () => {
              setProcurando(true);
              const v = await descobrir(texto).finally(() => setProcurando(false));
              if (v === null) return avisar("Não encontramos uma categoria para isso. Tente outra palavra.");
              aoEscolher(v);
              fechar();
            }}
          >
            {procurando ? "Procurando…" : "Achar a categoria mais próxima"}
          </button>
        )}
        {achadas.length > VISIVEIS && (
          <p className="apagado">
            Mostrando {VISIVEIS} de {numero(achadas.length)}. Digite para encontrar as outras.
          </p>
        )}
      </Dialogo>
    </>
  );
}
