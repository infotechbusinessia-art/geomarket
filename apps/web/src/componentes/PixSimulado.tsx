import { CREDIT_PACKAGES, type PacoteId } from "@infotech/core";
import { useState } from "react";
import { api, mensagemDe } from "../lib/api";
import { useConta } from "../lib/conta";
import { creditos, numero, reais } from "../lib/formato";
import { avisar, Dialogo, Falha } from "./ui";

export function PixSimulado({ pacote, aoFechar }: { pacote: PacoteId | null; aoFechar: () => void }) {
  const { definirSaldo } = useConta();
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  // Um identificador por abertura: tocar duas vezes não cria dois pagamentos.
  const [idem, setIdem] = useState(() => crypto.randomUUID());
  const p = pacote && CREDIT_PACKAGES[pacote];

  const pagar = async () => {
    if (!p) return;
    setEnviando(true);
    setErro("");
    try {
      const { pagamentoId } = await api<{ pagamentoId: string }>("/v1/pagamentos/pix", {
        pacoteId: p.id,
        idem: `${p.id}-${idem}`,
      });
      const r = await api<{ saldo: number; creditos: number }>(
        `/v1/pagamentos/${pagamentoId}/simular-aprovacao`,
        {},
      );
      definirSaldo(r.saldo);
      setIdem(crypto.randomUUID());
      avisar(`${creditos(r.creditos)} adicionados. Seu saldo é de ${numero(r.saldo)}.`);
      aoFechar();
    } catch (e) {
      setErro(mensagemDe(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialogo aberto={Boolean(p)} titulo="Pix simulado" aoFechar={aoFechar}>
      {p && (
        <>
          <dl className="conta">
            <div>
              <dt>Pacote</dt>
              <dd>{creditos(p.credits)}</dd>
            </div>
            <div>
              <dt>Valor de tabela</dt>
              <dd>{reais(p.priceReais)}</dd>
            </div>
            <div className="conta-total">
              <dt>Você paga agora</dt>
              <dd>{reais(0)}</dd>
            </div>
          </dl>
          <p className="nota nota-atencao">
            Esta é uma versão de teste. Não existe código Pix para pagar: o botão abaixo simula a
            confirmação do banco e coloca os créditos no seu saldo.
          </p>
          {erro && <Falha mensagem={erro} />}
          <button type="button" className="botao botao-grande" disabled={enviando} onClick={pagar}>
            {enviando ? "Confirmando…" : "Simular pagamento do Pix"}
          </button>
        </>
      )}
    </Dialogo>
  );
}
