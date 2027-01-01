import { CREDIT_PACKAGES, LEVEL_CREDITS, type Nivel, type PacoteId } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { FRASE_DO_PRECO } from "../componentes/Levar";
import { PixSimulado } from "../componentes/PixSimulado";
import { avisar, Estado, Falha } from "../componentes/ui";
import { useAcesso } from "../lib/acesso";
import { api, ErroApi, mensagemDe, type Compra } from "../lib/api";
import { useConta } from "../lib/conta";
import { creditos, empresas, numero, reais } from "../lib/formato";
import { carrinho } from "../lib/guardado";
import { NIVEIS } from "../lib/lote";
import { atual } from "../lib/pacote";
import { useRecurso } from "../lib/recurso";
import "../estilo/conta.css";

type Orcamento = { empresas: number; creditos: number; por_nivel: number[]; ja_compradas: number; retiradas: number };

export function Carrinho() {
  const lotes = carrinho.usar();
  const { saldo, admin, definirSaldo, atualizar } = useConta();
  const acesso = useAcesso().dados;
  const navegar = useNavigate();
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [pacote, setPacote] = useState<PacoteId | null>(null);
  // Muda junto com o carrinho: repetir o mesmo pedido não cobra duas vezes.
  const idem = useMemo(() => crypto.randomUUID(), [lotes]);

  useEffect(atualizar, [atualizar]);

  const pedido = async () => ({
    versao: (await atual()).versao,
    itens: lotes.map(({ uf, nivel, linhas }) => ({ uf, nivel, linhas })),
  });
  // O preço final é do servidor: ele tira o que já foi comprado em qualquer mês e o que saiu da base.
  const orcamento = useRecurso(lotes.length ? `orcamento:${idem}` : null, async () =>
    api<Orcamento>("/api/v1/compras/orcamento", await pedido()).catch((e) => {
      if (e instanceof ErroApi && e.status === 409) {
        carrinho.limpar();
        avisar("A base foi atualizada e o carrinho foi esvaziado. Refaça a busca.");
      }
      throw e;
    }),
  );

  if (!lotes.length) {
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

  const o = orcamento.dados;
  const custo = o?.creditos ?? null;
  // Quantas saem abaixo do nível pedido. Só dá para dizer com um nível maior no carrinho e sem empresa repetida.
  const maiores = NIVEIS.flatMap((n, i) => {
    const qtd = lotes.reduce((s, l) => s + (l.nivel === n.id ? l.qtd : 0), 0);
    return i && qtd ? [{ i, qtd }] : [];
  });
  const semDado = o && maiores.length === 1 && !o.ja_compradas && !o.retiradas ? maiores[0]!.qtd - o.por_nivel[maiores[0]!.i]! : 0;
  // Admin não gasta crédito: nunca aparece "faltam créditos". Quem decide de fato é o servidor.
  const falta = admin || saldo === null || custo === null ? 0 : Math.max(0, custo - saldo);
  const sugestao = Object.values(CREDIT_PACKAGES).find((p) => p.credits >= falta) ?? Object.values(CREDIT_PACKAGES).at(-1)!;
  const precisaEntrar = !admin && acesso?.login === "email" && !acesso.email;

  const comprar = async () => {
    setEnviando(true);
    setErro("");
    try {
      const descricao = lotes.length === 1 ? lotes[0]!.nome : `${lotes[0]!.nome} e mais ${lotes.length - 1}`;
      const r = await api<{ compra: Compra; saldo: number }>("/api/v1/compras", { ...(await pedido()), idem, descricao });
      definirSaldo(r.saldo);
      navegar(`/compras?id=${r.compra.id}&nova=1`);
      carrinho.limpar();
    } catch (e) {
      if (e instanceof ErroApi && e.dados.entrar) return navegar("/conta?volta=/carrinho");
      setErro(mensagemDe(e));
      atualizar();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina pagina-dupla">
      <h1>Carrinho</h1>
      <section className="cartao resumo-compra" aria-label="Resumo da compra" aria-busy={!o && !orcamento.erro}>
        {orcamento.erro ? (
          <Falha mensagem="Não foi possível calcular o preço." aoTentar={orcamento.tentarDeNovo} />
        ) : (
          <dl className="conta">
            {o?.por_nivel.map(
              (n, i) =>
                n > 0 && (
                  <div key={NIVEIS[i]!.id}>
                    <dt>
                      {empresas(n)}, {NIVEIS[i]!.nome}
                    </dt>
                    <dd>{creditos(n * LEVEL_CREDITS[NIVEIS[i]!.id])}</dd>
                  </div>
                ),
            )}
            {Boolean(o?.ja_compradas) && (
              <div>
                <dt>{empresas(o!.ja_compradas)} que você já comprou</dt>
                <dd>sem custo</dd>
              </div>
            )}
            {Boolean(o?.retiradas) && (
              <div>
                <dt>{empresas(o!.retiradas)} fora da base a pedido</dt>
                <dd>sem custo</dd>
              </div>
            )}
            <div>
              <dt>Total</dt>
              <dd>{custo === null ? "…" : creditos(custo)}</dd>
            </div>
            <div>
              <dt>Seu saldo</dt>
              <dd>{saldo === null ? "…" : creditos(saldo)}</dd>
            </div>
            <div className="conta-total">
              <dt>{falta ? "Faltam" : "Saldo depois da compra"}</dt>
              <dd>{saldo === null || custo === null ? "…" : creditos(falta || saldo - custo)}</dd>
            </div>
          </dl>
        )}
        <p className="nota nota-certo">
          <span>
            <strong>{FRASE_DO_PRECO}</strong>{" "}
            {semDado > 0
              ? `${empresas(semDado)} ${semDado === 1 ? "não tem" : "não têm"} tudo do nível que você pediu e ${semDado === 1 ? "sai" : "saem"} mais ${semDado === 1 ? "barata" : "baratas"}.`
              : "Sem o dado do nível, a empresa sai mais barata."}
          </span>
        </p>
        {erro && <Falha mensagem={erro} />}
        {precisaEntrar ? (
          <>
            <Link to="/conta?volta=/carrinho" className="botao botao-grande">
              Entrar para comprar
            </Link>
            <p className="apagado">Enviamos um código para o seu e-mail. O carrinho continua aqui.</p>
          </>
        ) : falta > 0 ? (
          <>
            <button type="button" className="botao botao-grande" onClick={() => setPacote(sugestao.id)}>
              Adicionar {creditos(sugestao.credits)}
            </button>
            <p className="apagado">
              Pacote de {reais(sugestao.priceReais)}, com Pix simulado: nada é cobrado. <Link to="/creditos">Ver outros pacotes</Link>
            </p>
          </>
        ) : (
          <>
            <button type="button" className="botao botao-grande" disabled={enviando || (saldo === null && !admin) || !o?.empresas} onClick={comprar}>
              {enviando ? "Comprando…" : o && !o.empresas ? "Você já tem todas" : `Comprar por ${custo === null ? "…" : creditos(custo)}`}
            </button>
            <p className="apagado">O arquivo sai na hora, em Excel e CSV.</p>
          </>
        )}
      </section>

      <section aria-label="Listas no carrinho">
        <ul className="itens">
          {lotes.map((l) => (
            <li key={l.id}>
              <div>
                <strong>{l.nome}</strong>
                <span>
                  {empresas(l.qtd)} · até {creditos(l.creditos)}
                </span>
                <label>
                  <span className="so-leitor">Nível de {l.nome}</span>
                  <select className="campo" value={l.nivel} onChange={(e) => carrinho.mudarNivel(l.id, e.target.value as Nivel)}>
                    {NIVEIS.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.nome}, até {creditos(LEVEL_CREDITS[n.id])} por empresa
                      </option>
                    ))}
                  </select>
                </label>
                {l.busca && <Link to={`/buscar?${l.busca}`}>Ver a busca</Link>}
              </div>
              <button type="button" className="botao-icone" aria-label={`Remover ${l.nome}`} onClick={() => carrinho.remover(l.id)}>
                <Icone nome="lixeira" />
              </button>
            </li>
          ))}
        </ul>
        <div className="acoes">
          <Link to="/buscar" className="botao botao-claro">
            Continuar buscando
          </Link>
          {lotes.length > 1 && (
            <button type="button" className="botao botao-texto" onClick={carrinho.limpar}>
              Esvaziar carrinho ({numero(lotes.length)})
            </button>
          )}
        </div>
      </section>
      <PixSimulado pacote={pacote} aoFechar={() => setPacote(null)} />
    </div>
  );
}
