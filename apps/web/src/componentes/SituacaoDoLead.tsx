import { useState } from "react";
import { ESTADOS_DO_LEAD, type EstadoDoLead } from "../lib/acompanhamento";
import { mensagemDe } from "../lib/api";
import { avisar } from "./ui";

export function SituacaoDoLead({ nome, estado, aoMudar, visivel = false }: { visivel?: boolean; nome: string; estado: EstadoDoLead; aoMudar: (novo: EstadoDoLead) => Promise<void> }) {
  const [enviando, setEnviando] = useState(false);
  return (
    <label className="lead">
      {visivel && <span aria-hidden="true">Situação deste contato</span>}
      <span className="so-leitor">Situação de {nome}</span>
      <select
        className="campo"
        data-estado={estado}
        disabled={enviando}
        value={estado}
        onChange={(e) => {
          setEnviando(true);
          aoMudar(e.target.value as EstadoDoLead)
            .catch((falha) => avisar(mensagemDe(falha)))
            .finally(() => setEnviando(false));
        }}
      >
        {ESTADOS_DO_LEAD.map((x) => (
          <option key={x.id} value={x.id}>
            {x.nome}
          </option>
        ))}
      </select>
    </label>
  );
}
