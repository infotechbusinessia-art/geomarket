import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { Falha } from "../componentes/ui";
import { api, ErroApi, mensagemDe } from "../lib/api";
import { useConta } from "../lib/conta";
import { responder } from "../lib/consultor";
import type { Acao } from "../lib/duvidas";
import "../estilo/conta.css";

type DaIa = { resposta: string | null; modo: "ia" | "dados"; motivo?: string; usadas?: number; limite?: number };
type Resposta = DaIa & { texto: string; acoes: Acao[] };
type Fala = { de: "voce"; texto: string } | { de: "consultor"; r: Resposta };

const SUGESTOES = [
  "Quem compra queijo em Campinas?",
  "Quantas padarias há em Minas Gerais?",
  "Quais setores são fortes em Recife?",
  "Os telefones funcionam?",
];

function origem(r: Resposta): string {
  if (r.modo === "ia") {
    const restam = (r.limite ?? 0) - (r.usadas ?? 0);
    return `Texto escrito por IA com os números da base. ${
      restam ? `Restam ${restam} respostas com IA hoje.` : "Era a última resposta com IA hoje."
    }`;
  }
  if (r.motivo === "limite_diario") {
    return "Você já usou as 5 respostas com IA de hoje. Esta foi calculada direto da base, sem IA.";
  }
  if (r.motivo === "entrar") return "Resposta calculada direto da base. Entre com seu e-mail para ter respostas com IA.";
  return "Resposta calculada direto da base, sem IA.";
}

export function Consultor() {
  const { atualizar } = useConta();
  const [falas, setFalas] = useState<Fala[]>([]);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const fim = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (falas.length) fim.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [falas, enviando, erro]);

  const perguntar = async (pergunta: string) => {
    const mensagem = pergunta.trim();
    if (mensagem.length < 2 || enviando) return;
    setFalas((f) => [...f, { de: "voce", texto: mensagem }]);
    setTexto("");
    setErro("");
    setEnviando(true);
    try {
      const { texto: fatos, acoes } = await responder(mensagem);
      // A IA só reescreve o que foi calculado aqui. Se ela falhar, vale o texto calculado.
      const ia = await api<DaIa>("/v1/ia/mensagens", { mensagem, fatos }).catch(
        (): DaIa => ({ resposta: null, modo: "dados", motivo: "ia_indisponivel" }),
      );
      setFalas((f) => [...f, { de: "consultor", r: { ...ia, texto: ia.resposta ?? fatos, acoes } }]);
      atualizar();
    } catch (e) {
      console.error(e);
      setErro(e instanceof ErroApi ? mensagemDe(e) : "Não foi possível ler a base. Confira a internet e pergunte de novo.");
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina conversa">
      <h1>Consultor</h1>
      <p className="secao-texto">
        Pergunte quem compra o seu produto, quantas empresas há em uma cidade ou como o portal funciona. As respostas usam só os
        números da base.
      </p>

      <div className="falas" aria-live="polite">
        {falas.map((f, i) =>
          f.de === "voce" ? (
            <p key={i} className="fala fala-voce">
              {f.texto}
            </p>
          ) : (
            <div key={i} className="fala fala-consultor">
              <p>{f.r.texto}</p>
              {f.r.acoes.map((a) => (
                <Link key={a.href} to={a.href} className="botao botao-claro">
                  {a.rotulo}
                  <Icone nome="seta" />
                </Link>
              ))}
              <small>{origem(f.r)}</small>
            </div>
          ),
        )}
        {enviando && <p className="fala fala-consultor pensando">Consultando a base…</p>}
        {erro && <Falha mensagem={erro} />}
        <div ref={fim} />
      </div>

      {!falas.length && (
        <ul className="sugestoes">
          {SUGESTOES.map((s) => (
            <li key={s}>
              <button type="button" className="botao botao-claro" onClick={() => perguntar(s)}>
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="pergunta"
        onSubmit={(e) => {
          e.preventDefault();
          void perguntar(texto);
        }}
      >
        <label className="so-leitor" htmlFor="pergunta">
          Sua pergunta
        </label>
        <input
          id="pergunta"
          className="campo"
          maxLength={300}
          autoComplete="off"
          enterKeyHint="send"
          placeholder="Escreva sua pergunta"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <button className="botao" aria-label="Perguntar" disabled={enviando || texto.trim().length < 2}>
          <Icone nome="enviar" />
        </button>
      </form>
    </div>
  );
}
