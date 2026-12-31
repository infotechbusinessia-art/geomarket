import { CREDIT_PACKAGES, type PacoteId } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { PixSimulado } from "../componentes/PixSimulado";
import { avisar, Estado, Falha } from "../componentes/ui";
import { api, ErroApi, mensagemDe, type Compra } from "../lib/api";
import { useConta } from "../lib/conta";
import { creditos, empresas, numero, reais } from "../lib/formato";
import { carrinho } from "../lib/guardado";

const PRIMEIRAS = 20;

export function Carrinho() {
  const itens = carrinho.usar();
  const { saldo, definirSaldo, atualizar } = useConta();
  const navegar = useNavigate();
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [pacote, setPacote] = useState<PacoteId | null>(null);
  const [todos, setTodos] = useState(false);
  // Muda junto com o carrinho: repetir o mesmo pedido não cobra duas vezes.
  const idem = useMemo(() => crypto.randomUUID(), [itens]);

  useEffect(atualizar, [atualizar]);

  if (!itens.length) {
    return (
      <div className="pagina">
        <h1>Carrinho</h1>
        <Estado
          icone="carrinho"
          titulo="Seu carrinho está vazio"
          acao={
            <Link to="/buscar" className="botao">
              Buscar empresas
            </Link>
          }
        >
          Adicione empresas na busca. Você só gasta créditos quando confirmar aqui.
        </Estado>
      </div>
    );
  }

  const custo = itens.length;
  const falta = saldo === null ? 0 : Math.max(0, custo - saldo);
  const sugestao = Object.values(CREDIT_PACKAGES).find((p) => p.credits >= falta)!;

  const comprar = async () => {
    setEnviando(true);
    setErro("");
    try {
      const r = await api<{ compra: Compra; saldo: number }>("/v1/compras", {
        itens: itens.map((i) => ({ lead_id: i.id, nivel: "essencial" })),
        idem,
      });
      definirSaldo(r.saldo);
      navegar(`/compras?id=${r.compra.id}&nova=1`);
      carrinho.limpar();
    } catch (e) {
      const fora = e instanceof ErroApi && (e.dados.indisponiveis as number[] | undefined);
      if (fora) {
        carrinho.remover(fora);
        avisar(`${empresas(fora.length)} ${fora.length === 1 ? "saiu" : "saíram"} do carrinho.`);
      }
      setErro(mensagemDe(e));
      atualizar();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina pagina-dupla">
      <h1>Carrinho</h1>
      <section className="cartao resumo-compra" aria-label="Resumo da compra">
        <dl className="conta">
          <div>
            <dt>{empresas(custo)}</dt>
            <dd>{creditos(custo)}</dd>
          </div>
          <div>
            <dt>Seu saldo</dt>
            <dd>{saldo === null ? "…" : creditos(saldo)}</dd>
          </div>
          <div className="conta-total">
            <dt>{falta ? "Faltam" : "Saldo depois da compra"}</dt>
            <dd>{saldo === null ? "…" : creditos(falta || saldo - custo)}</dd>
          </div>
        </dl>
        {erro && <Falha mensagem={erro} />}
        {falta > 0 ? (
          <>
            <button type="button" className="botao botao-grande" onClick={() => setPacote(sugestao.id)}>
              Adicionar {creditos(sugestao.credits)}
            </button>
            <p className="apagado">
              Pacote de {reais(sugestao.priceReais)}, com Pix simulado: nada é cobrado.{" "}
              <Link to="/creditos">Ver outros pacotes</Link>
            </p>
          </>
        ) : (
          <>
            <button
              type="button"
              className="botao botao-grande"
              disabled={enviando || saldo === null}
              onClick={comprar}
            >
              {enviando ? "Preparando o arquivo…" : `Comprar por ${creditos(custo)}`}
            </button>
            <p className="apagado">
              O arquivo sai na hora, em Excel e CSV. Empresa que você já comprou não é cobrada de novo.
            </p>
          </>
        )}
      </section>

      <section aria-label="Empresas no carrinho">
        <ul className="itens">
          {itens.slice(0, todos ? undefined : PRIMEIRAS).map((i) => (
            <li key={i.id}>
              <div>
                <strong>{i.nome}</strong>
                <span>
                  {i.atividade} · {i.cidade}
                </span>
                {i.ei && <span className="apagado">Empresário individual, sem contato</span>}
              </div>
              <button
                type="button"
                className="botao-icone"
                aria-label={`Remover ${i.nome}`}
                onClick={() => carrinho.remover([i.id])}
              >
                <Icone nome="lixeira" />
              </button>
            </li>
          ))}
        </ul>
        <div className="acoes">
          {!todos && itens.length > PRIMEIRAS && (
            <button type="button" className="botao botao-claro" onClick={() => setTodos(true)}>
              Mostrar as outras {numero(itens.length - PRIMEIRAS)}
            </button>
          )}
          <Link to="/buscar" className="botao botao-claro">
            Continuar buscando
          </Link>
          <button type="button" className="botao botao-texto" onClick={carrinho.limpar}>
            Esvaziar carrinho
          </button>
        </div>
      </section>
      <PixSimulado pacote={pacote} aoFechar={() => setPacote(null)} />
    </div>
  );
}
