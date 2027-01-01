import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Carregando, Falha } from "../../componentes/ui";
import { api, mensagemDe } from "../../lib/api";
import { dataHora } from "../../lib/formato";
import { useRecurso } from "../../lib/recurso";

type Registro = { id: number; em: number; por: string; acao: string; de: unknown; para: unknown };
type Resposta = { registros: Registro[]; cursor: string | null };

const ACOES: Record<string, string> = {
  "painel.ver": "Abriu o painel",
  "painel.exportar": "Exportou tabela do painel",
  "resumo.ver": "Gerou o resumo do dia",
  "empresas.buscar": "Buscou empresas",
  "empresas.resumo": "Viu a cobertura",
  "empresas.exportar": "Exportou empresas",
  "empresas.ver": "Abriu uma empresa",
  "empresas.subtipo": "Corrigiu o tipo",
  "empresas.reprocessar": "Pediu para reprocessar",
  "subtipo.testar": "Testou o classificador",
  "execucoes.ver": "Viu as execuções",
  "auditoria.ver": "Viu a auditoria",
  controle: "Mudou um controle",
  optout: "Retirou empresa da venda",
};

/** Cada valor em uma linha curta, sem chaves nem aspas. */
function escrever(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v !== "object") return typeof v === "boolean" ? (v ? "sim" : "não") : String(v);
  return Object.entries(v)
    .map(([k, x]) => [k, escrever(x)] as const)
    .filter(([, x]) => x)
    .map(([k, x]) => `${k}: ${x}`)
    .join(" · ");
}

/** Quem viu ou mudou o quê no admin. Só leitura: nada aqui apaga registro. */
export function Auditoria() {
  const [params, setParams] = useSearchParams();
  const acao = params.get("acao") ?? "";
  const { dados, erro, tentarDeNovo } = useRecurso(`admin-auditoria:${acao}`, () => api<Resposta>(`/api/admin/auditoria?${new URLSearchParams({ acao })}`));
  const [mais, setMais] = useState<{ acao: string; paginas: Resposta[] }>({ acao: "", paginas: [] });
  const [falha, setFalha] = useState("");
  const extras = mais.acao === acao ? mais.paginas : [];
  const cursor = (extras.at(-1) ?? dados)?.cursor;
  return (
    <section className="cartao bloco auditoria-bloco" aria-label="Auditoria">
      <h2>Auditoria</h2>
      <p className="apagado">Toda consulta a dados de empresa e toda mudança feita no admin ficam aqui. Sem registro, a consulta não sai.</p>
      <label className="grupo">
        Ação
        <select
          className="campo"
          value={acao}
          onChange={(e) =>
            setParams(
              (p) => {
                const q = new URLSearchParams(p);
                if (e.target.value) q.set("acao", e.target.value);
                else q.delete("acao");
                return q;
              },
              { replace: true },
            )
          }
        >
          <option value="">Todas</option>
          {Object.entries(ACOES).map(([v, nome]) => (
            <option key={v} value={v}>
              {nome}
            </option>
          ))}
        </select>
      </label>
      {erro ? (
        <Falha mensagem="Não foi possível carregar a auditoria." aoTentar={tentarDeNovo} />
      ) : !dados ? (
        <Carregando linhas={4} />
      ) : !dados.registros.length ? (
        <p className="nota">Nada registrado com esta ação.</p>
      ) : (
        <ul className="auditoria">
          {[dados, ...extras].flatMap((r) => r.registros).map((r) => (
            <li key={r.id}>
              <strong>{ACOES[r.acao] ?? r.acao}</strong>
              <span className="apagado">
                {dataHora(r.em)} · {r.por}
              </span>
              {escrever(r.de) && <span>Antes: {escrever(r.de)}</span>}
              {escrever(r.para) && (
                <span>
                  {escrever(r.de) ? "Depois: " : ""}
                  {escrever(r.para)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {falha && <Falha mensagem={falha} />}
      {cursor && (
        <button
          type="button"
          className="botao botao-claro"
          onClick={() =>
            api<Resposta>(`/api/admin/auditoria?${new URLSearchParams({ acao, cursor })}`).then(
              (r) => setMais({ acao, paginas: [...extras, r] }),
              (x) => setFalha(mensagemDe(x)),
            )
          }
        >
          Mais antigos
        </button>
      )}
    </section>
  );
}
