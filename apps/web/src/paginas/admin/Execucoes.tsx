import { useState } from "react";
import { Carregando, Dados, Etiqueta, Falha, Numeros, SituacaoFrente } from "../../componentes/ui";
import { api, mensagemDe } from "../../lib/api";
import { dataHora, numero } from "../../lib/formato";
import { useRecurso } from "../../lib/recurso";
import { FRENTES } from "./comum";

type DaFrente = { achados?: number; estado?: string; detalhe?: string; fila?: number } & Record<string, unknown>;
type Execucao = { id: string; uf: string; inicio: number; fim: number | null; estado: string; resumo: Record<string, DaFrente> & { uso?: Record<string, unknown> } };
type Resposta = { execucoes: Execucao[]; pendencias: { reprocessar: number; correcoes: number } | null; cursor: string | null };

const ESTADO: Record<string, [nome: string, tom: "certo" | "atencao" | "erro" | "azul"]> = {
  ok: ["Terminou", "certo"],
  parcial: ["Terminou em parte", "atencao"],
  erro: ["Com erro", "erro"],
  rodando: ["Rodando", "azul"],
};
const n = (v: unknown) => (typeof v === "number" ? v : 0);

/** O que cada execução dos robôs fez e gastou, e o que o admin pediu e ainda vai ser aplicado. */
export function Execucoes() {
  const { dados, erro, tentarDeNovo } = useRecurso("admin-execucoes", () => api<Resposta>("/api/admin/execucoes"));
  const [mais, setMais] = useState<Resposta[]>([]);
  const [falha, setFalha] = useState("");
  if (erro) return <Falha mensagem="Não foi possível carregar as execuções." aoTentar={tentarDeNovo} />;
  if (!dados) return <Carregando texto="Carregando execuções" linhas={2} />;
  const lista = [dados, ...mais].flatMap((r) => r.execucoes);
  const cursor = (mais.at(-1) ?? dados).cursor;
  const ultima = lista.find((e) => e.estado !== "rodando");
  return (
    <section className="cartao bloco">
      <h2>Execuções e uso</h2>
      <Numeros
        itens={[
          ["Empresas a reprocessar", numero(dados.pendencias?.reprocessar ?? 0), "pedidas aqui, ainda na fila"],
          ["Correções de tipo em vigor", numero(dados.pendencias?.correcoes ?? 0), "os robôs respeitam"],
          ["Buscas Tavily na última", ultima ? numero(n(ultima.resumo.uso?.tavily)) : "-", ultima?.resumo.uso?.tavily_esgotada ? "cota do dia esgotada" : "dentro da cota grátis"],
          ["Chamadas de IA na última", ultima ? numero(n(ultima.resumo.C?.chamadas_ia)) : "-", ultima ? `${numero(n(ultima.resumo.C?.erros_ia))} com erro` : undefined],
        ]}
      />
      {!lista.length && <p className="apagado">Nenhuma execução registrada ainda.</p>}
      <ul className="execucoes">
        {lista.map((e) => {
          const [nome, tom] = ESTADO[e.estado] ?? [e.estado, "azul"];
          const c = e.resumo.C;
          return (
            <li key={`${e.id}-${e.uf}`}>
              <details>
                <summary>
                  <span>
                    <strong>
                      {e.uf || "Brasil"} · {dataHora(e.inicio)}
                    </strong>
                    <small>{e.fim ? `${numero(Math.max(1, Math.round((e.fim - e.inicio) / 60)))} min` : "em andamento"} · execução {e.id}</small>
                  </span>
                  <Etiqueta tom={tom}>{nome}</Etiqueta>
                </summary>
                <ul className="frentes-execucao">
                  {FRENTES.filter(([f]) => e.resumo[f]).map(([f, titulo]) => {
                    const r = e.resumo[f]!;
                    const ruim = r.estado === "erro" || r.estado === "quebrada";
                    return (
                      <li key={f}>
                        <strong>
                          {f}. {titulo}
                        </strong>
                        <SituacaoFrente
                          situacao={ruim ? "erro" : r.estado === "bloqueada" ? "bloqueada" : r.estado === "ok" ? "achou" : "nao_achou"}
                          texto={r.estado === "quebrada" ? "Autoteste falhou" : r.estado === "ok" ? "Terminou" : r.estado === "desligada" ? "Desligada" : r.estado === "bloqueada" ? "Fonte bloqueou" : ruim ? "Erro" : (r.estado ?? "Sem situação")}
                        />
                        <span>
                          {numero(n(r.achados))} achados · {numero(n(r.fila))} na fila
                        </span>
                        {r.detalhe && <small>{String(r.detalhe)}</small>}
                      </li>
                    );
                  })}
                </ul>
                {c && (
                  <Dados
                    itens={[
                      ["IA usada", c.provedor_usado ? String(c.provedor_usado) : "Nenhuma"],
                      ["Chamadas de IA", `${numero(n(c.chamadas_ia))}, com ${numero(n(c.respostas_ok))} respostas e ${numero(n(c.erros_ia))} erros`],
                      ["Último erro da IA", c.ultimo_erro_ia ? String(c.ultimo_erro_ia) : null],
                      // Execuções de antes desta versão não dizem o que o disjuntor fez.
                      ["Disjuntor da IA", typeof c.disjuntor === "string" ? c.disjuntor || "Não abriu" : "Sem registro"],
                      ["Cardápios achados", numero(n(c.com_cardapio))],
                      ["Buscas Tavily", `${numero(n(e.resumo.uso?.tavily))}${e.resumo.uso?.tavily_esgotada ? ", cota esgotada" : ""}`],
                    ]}
                  />
                )}
              </details>
            </li>
          );
        })}
      </ul>
      {falha && <Falha mensagem={falha} />}
      {cursor && (
        <button
          type="button"
          className="botao botao-claro"
          onClick={() =>
            api<Resposta>(`/api/admin/execucoes?cursor=${cursor}`).then(
              (r) => setMais((m) => [...m, r]),
              (x) => setFalha(mensagemDe(x)),
            )
          }
        >
          Mais antigas
        </button>
      )}
    </section>
  );
}
