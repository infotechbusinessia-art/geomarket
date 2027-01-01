import { MAX_EMPRESAS_POR_COMPRA, type Nivel } from "@infotech/core";
import { useMemo, useState } from "react";
import type { Achados } from "../lib/busca";
import { creditos, empresas, numero } from "../lib/formato";
import { carrinho, quantasNoCarrinho } from "../lib/guardado";
import { montarLote, NIVEIS, selecionar, type Selecao } from "../lib/lote";
import { avisar, Dialogo } from "./ui";

export const FRASE_DO_PRECO = "Você só paga pelo que existe.";

/** Quantas das escolhidas têm o que o nível promete, dito em palavras. */
export function quantasTem(nivel: Nivel, s: Pick<Selecao, "comSite" | "comVertical" | "linhas">): string {
  const n = s.linhas.length;
  if (nivel === "essencial") return "Vale para todas";
  const tem = nivel === "completo" ? s.comSite : s.comVertical;
  if (!tem) return "Nenhuma destas tem: saem pelo nível que tiverem";
  if (tem === n) return "Todas têm";
  return `${numero(tem)} ${tem === 1 ? "tem" : "têm"}; ${numero(n - tem)} ${n - tem === 1 ? "sai" : "saem"} pelo nível que ${n - tem === 1 ? "tiver" : "tiverem"}`;
}

/** Escolha do nível, com o preço de cada um, antes de pôr no carrinho. */
export function Levar({
  aberto,
  achados,
  escolhidas,
  fora,
  clientes,
  titulo,
  busca,
  aoFechar,
  aoLevar,
}: {
  aberto: boolean;
  achados: Achados;
  escolhidas: ReadonlySet<number>;
  fora: ReadonlyArray<ReadonlySet<number>>;
  clientes: ReadonlySet<number> | null;
  titulo: string;
  busca: string;
  aoFechar: () => void;
  aoLevar: () => void;
}) {
  const lotes = carrinho.usar();
  const [nivel, setNivel] = useState<Nivel>("essencial");
  const [tirarClientes, setTirarClientes] = useState(true);
  const cabem = MAX_EMPRESAS_POR_COMPRA - quantasNoCarrinho(lotes);
  const s = useMemo(
    () => (aberto ? selecionar(achados, cabem, tirarClientes && clientes ? [...fora, clientes] : fora, escolhidas) : null),
    [aberto, achados, cabem, clientes, tirarClientes, fora, escolhidas],
  );
  const sobra = s ? escolhidas.size - s.linhas.length : 0;
  return (
    <Dialogo aberto={aberto} titulo="Levar para o carrinho" aoFechar={aoFechar}>
      {s && (
        <>
          <p>
            <strong>{empresas(s.linhas.length)}</strong>
            {sobra > 0 && ` · ${numero(sobra)} ${sobra === 1 ? "ficou" : "ficaram"} de fora por já ${sobra === 1 ? "ser sua" : "serem suas"}, sair do filtro ou passar do limite`}
          </p>
          <fieldset className="niveis">
            <legend>O que vem de cada empresa</legend>
            {NIVEIS.map((n) => (
              <label key={n.id} className="nivel">
                <input type="radio" name="nivel" checked={nivel === n.id} onChange={() => setNivel(n.id)} />
                <span>
                  <strong>{n.nome}</strong>
                  <b>{creditos(s.creditos[n.id])}</b>
                  <small>{n.resumo}.</small>
                  <small className="nivel-conta">{quantasTem(n.id, s)}.</small>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="nota nota-certo">
            <span>
              <strong>{FRASE_DO_PRECO}</strong> Empresa sem site ou cardápio sai mais barata, no nível que tiver.
            </span>
          </p>
          {clientes && clientes.size > 0 && (
            <label className="marcar">
              <input type="checkbox" checked={tirarClientes} onChange={(e) => setTirarClientes(e.target.checked)} />
              Deixar de fora quem já é meu cliente
            </label>
          )}
          <button
            type="button"
            className="botao botao-grande"
            disabled={!s.linhas.length}
            onClick={() => {
              const preco = s.creditos[nivel];
              const entrou = carrinho.adicionar(montarLote({ uf: achados.uf, nome: titulo, busca, nivel, creditos: preco }, s.linhas));
              avisar(entrou ? `${empresas(s.linhas.length)} no carrinho por ${creditos(preco)}.` : "O carrinho está cheio. Compre o que já escolheu e continue depois.");
              if (entrou) aoLevar();
            }}
          >
            {s.linhas.length ? `Adicionar por ${creditos(s.creditos[nivel])}` : cabem > 0 ? "Nada novo para levar" : "O carrinho está cheio"}
          </button>
        </>
      )}
    </Dialogo>
  );
}
