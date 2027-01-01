import { useCallback, useEffect, useState } from "react";
import type { NomeIcone } from "../componentes/Icone";
import { api } from "./api";

export type EstadoDoLead = "novo" | "em_contato" | "cliente" | "sem_interesse" | "contato_errado";
export const ESTADOS_DO_LEAD: Array<{ id: EstadoDoLead; nome: string; icone: NomeIcone; tom: "neutro" | "azul" | "certo" | "atencao" }> = [
  { id: "novo", nome: "Novo", icone: "tracinho", tom: "neutro" },
  { id: "em_contato", nome: "Em contato", icone: "telefone", tom: "azul" },
  { id: "cliente", nome: "Virou cliente", icone: "certo", tom: "certo" },
  { id: "sem_interesse", nome: "Sem interesse", icone: "fechar", tom: "neutro" },
  { id: "contato_errado", nome: "Contato errado", icone: "alerta", tom: "atencao" },
];
export const nomeDoEstado = (e: EstadoDoLead) => ESTADOS_DO_LEAD.find((x) => x.id === e)!.nome;

/** O servidor aceita até 200 por vez. */
const POR_VEZ = 200;

/** Situação que a pessoa deu a cada empresa comprada. Quem não está no mapa é "novo". */
export function useAcompanhamento(ligado = true) {
  const [mapa, setMapa] = useState<ReadonlyMap<number, EstadoDoLead> | null>(null);
  const [erro, setErro] = useState(false);
  const [vez, setVez] = useState(0);
  useEffect(() => {
    if (!ligado) return;
    let vivo = true;
    setErro(false);
    api<{ itens: Array<{ etiqueta: number; estado: EstadoDoLead }> }>("/v1/acompanhamento").then(
      (r) => vivo && setMapa(new Map(r.itens.map((i) => [i.etiqueta, i.estado]))),
      () => vivo && setErro(true),
    );
    return () => {
      vivo = false;
    };
  }, [ligado, vez]);

  const marcar = useCallback(async (etiquetas: readonly number[], estado: EstadoDoLead) => {
    for (let i = 0; i < etiquetas.length; i += POR_VEZ) {
      const parte = etiquetas.slice(i, i + POR_VEZ);
      await api("/v1/acompanhamento", { etiquetas: parte, estado });
      setMapa((m) => {
        const novo = new Map(m);
        for (const e of parte) {
          if (estado === "novo") novo.delete(e);
          else novo.set(e, estado);
        }
        return novo;
      });
    }
  }, []);
  const de = useCallback((etiqueta: number): EstadoDoLead => mapa?.get(etiqueta) ?? "novo", [mapa]);
  return { pronto: mapa !== null, erro, tentarDeNovo: () => setVez((v) => v + 1), de, marcar };
}
