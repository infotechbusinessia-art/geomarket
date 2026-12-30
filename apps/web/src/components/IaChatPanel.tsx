import { FormEvent, useState } from "react";
import { enviarMensagemIa } from "../lib/api";

type Msg = { role: "user" | "bot"; text: string };

export function IaChatPanel() {
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: "bot",
      text: "Olá! Sou o consultor grátis do portal. Pergunte sobre bairros, CNAE ou como comprar leads em SP.",
    },
  ]);
  const [input, setInput] = useState("");
  const [usadas, setUsadas] = useState(0);
  const [limite] = useState(5);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const texto = input.trim();
    if (!texto || loading) return;
    setInput("");
    setMessages((m) => [...m, { role: "user", text: texto }]);
    setLoading(true);
    setError(null);
    try {
      const res = await enviarMensagemIa(texto);
      setUsadas(res.usadas);
      setMessages((m) => [...m, { role: "bot", text: res.resposta }]);
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      setMessages((m) => [...m, { role: "bot", text: msg }]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <aside className="ia-panel" aria-label="Consultor IA">
      <header>
        <h3>Consultor IA</h3>
        <p className="muted">
          {usadas}/{limite} perguntas grátis hoje
        </p>
      </header>
      <div className="ia-messages">
        {messages.map((m, i) => (
          <div key={i} className={`ia-msg ${m.role}`}>
            {m.text}
          </div>
        ))}
      </div>
      <form className="ia-form" onSubmit={onSubmit}>
        {error ? <p className="muted" style={{ color: "#fca5a5", margin: 0 }}>{error}</p> : null}
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ex.: Quais bairros têm mais restaurantes?"
          maxLength={500}
          disabled={loading || usadas >= limite}
        />
        <button type="submit" className="btn btn-primary" disabled={loading || usadas >= limite}>
          {loading ? "Enviando…" : "Perguntar"}
        </button>
      </form>
    </aside>
  );
}