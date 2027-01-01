import { CREDIT_PACKAGES, type PacoteId } from "@infotech/core";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PixSimulado } from "../componentes/PixSimulado";
import { Carregando, Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";
import { useConta } from "../lib/conta";
import { creditos, dataHora, numero, reais } from "../lib/formato";
import { carrinho } from "../lib/guardado";
import "../estilo/conta.css";

type Movimento = { tipo: string; produto: string | null; delta: number; criado_em: number };

function descrever(m: Movimento): string {
  if (m.produto === "bonus") return "Bônus de boas-vindas";
  if (m.produto?.startsWith("pacote_")) return "Pacote de créditos (Pix simulado)";
  return m.delta < 0 ? "Compra de empresas" : "Crédito";
}

export function Creditos() {
  const { saldo } = useConta();
  const custo = carrinho.usar().reduce((s, l) => s + l.creditos, 0);
  const [pacote, setPacote] = useState<PacoteId | null>(null);
  const [extrato, setExtrato] = useState<Movimento[] | null>(null);
  const [erro, setErro] = useState("");

  useEffect(() => {
    api<{ extrato: Movimento[] }>("/v1/carteira").then(
      (r) => setExtrato(r.extrato),
      (e) => setErro(mensagemDe(e)),
    );
  }, [saldo]);

  return (
    <div className="pagina">
      <h1>Créditos</h1>
      <p className="saldo-grande">
        <span>Seu saldo</span>
        <strong>{saldo === null ? "…" : creditos(saldo)}</strong>
        {custo > 0 && (
          <Link to="/carrinho" className="botao">
            Voltar ao carrinho ({creditos(custo)})
          </Link>
        )}
      </p>

      <h2>Adicionar créditos</h2>
      <p className="secao-texto">
        Uma empresa custa 1 crédito no nível Essencial, 3 no Completo e 8 no Vertical. Os créditos valem por um ano. O Pix é simulado:
        nada é cobrado.
      </p>
      <ul className="pacotes">
        {Object.values(CREDIT_PACKAGES).map((p) => (
          <li key={p.id} className="cartao">
            <strong>{numero(p.credits)} créditos</strong>
            <span className="preco">{reais(p.priceReais)}</span>
            <small>{reais(p.priceReais / p.credits)} por crédito</small>
            <button
              type="button"
              className="botao botao-claro"
              aria-label={`Escolher ${numero(p.credits)} créditos`}
              onClick={() => setPacote(p.id)}
            >
              Escolher
            </button>
          </li>
        ))}
      </ul>

      <h2>Extrato</h2>
      {erro ? (
        <Falha mensagem={erro} />
      ) : !extrato ? (
        <Carregando linhas={2} />
      ) : !extrato.length ? (
        <p className="apagado">Nenhum movimento ainda. Os créditos de boas-vindas já estão no saldo.</p>
      ) : (
        <ul className="extrato">
          {extrato.map((m, i) => (
            <li key={i}>
              <span>
                {descrever(m)}
                <small>{dataHora(m.criado_em)}</small>
              </span>
              <strong className={m.delta > 0 ? "positivo" : ""}>
                {m.delta > 0 ? "+" : "−"}
                {numero(Math.abs(m.delta))}
              </strong>
            </li>
          ))}
        </ul>
      )}
      <PixSimulado pacote={pacote} aoFechar={() => setPacote(null)} />
    </div>
  );
}
