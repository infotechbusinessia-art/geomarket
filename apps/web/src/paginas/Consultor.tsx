import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icone } from "../componentes/Icone";
import { Falha } from "../componentes/ui";
import { api, mensagemDe } from "../lib/api";
import { useConta } from "../lib/conta";

type Resposta = {
  resposta: string;
  modo: "ia" | "dados";
  motivo?: string;
  acoes: Array<{ rotulo: string; href: string }>;
  usadas?: number;
  limite?: number;
};
type Fala = { de: "voce"; texto: string } | { de: "consultor"; r: Resposta };

const SUGESTOES = [
  "Quantos restaurantes há em Campinas?",
  "Quais cidades têm mais padarias?",
  "Quais setores são fortes em Santos?",
  "Quanto custa e o que vem no arquivo?",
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
      const r = await api<Resposta>("/v1/ia/mensagens", { mensagem });
      setFalas((f) => [...f, { de: "consultor", r }]);
      atualizar();
    } catch (e) {
      setErro(mensagemDe(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="pagina conversa">
      <h1>Consultor</h1>
      <p className="secao-texto">
        Pergunte sobre setores, cidades ou como o portal funciona. As respostas usam só os números desta
        base de teste.
      </p>

      <div className="falas" aria-live="polite">
        {falas.map((f, i) =>
          f.de === "voce" ? (
            <p key={i} className="fala fala-voce">
              {f.texto}
            </p>
          ) : (
            <div key={i} className="fala fala-consultor">
              <p>{f.r.resposta}</p>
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
