import { useEffect, useMemo, useState } from "react";
import { ESTADOS_DO_LEAD, nomeDoEstado, type EstadoDoLead } from "../lib/acompanhamento";
import { entregar, recortarEntrega, salvar, SITUACAO, type Entrega } from "../lib/baixar";
import { empresas, plural } from "../lib/formato";
import { Carregando, Dialogo, Falha } from "./ui";

const SO_CONTATO = new Set([SITUACAO, "CNPJ", "Razão social", "Nome fantasia", "Telefone", "Telefone 2", "E-mail", "Contato pode ser do contador", "Bairro", "Cidade", "UF"]);

/** Formato, colunas, filtro por situação e a contagem exata do que vai no arquivo. */
export function Exportar({
  id,
  de,
  temSituacao,
  inicial = "",
  aoFechar,
}: {
  id: string | null;
  de: (etiqueta: number) => EstadoDoLead;
  temSituacao: boolean;
  inicial?: EstadoDoLead | "";
  aoFechar: () => void;
}) {
  return (
    <Dialogo aberto={id !== null} titulo="Exportar" aoFechar={aoFechar}>
      {id && <Folha key={id} id={id} de={de} temSituacao={temSituacao} inicial={inicial} aoFechar={aoFechar} />}
    </Dialogo>
  );
}

function Folha({ id, de, temSituacao, inicial, aoFechar }: { id: string; de: (etiqueta: number) => EstadoDoLead; temSituacao: boolean; inicial: EstadoDoLead | ""; aoFechar: () => void }) {
  const [entrega, setEntrega] = useState<Entrega | null>(null);
  const [andamento, setAndamento] = useState(0);
  const [erro, setErro] = useState(false);
  const [vez, setVez] = useState(0);
  const [formato, setFormato] = useState<"xlsx" | "csv">("xlsx");
  const [situacao, setSituacao] = useState<EstadoDoLead | "">(inicial);
  const [fora, setFora] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let vivo = true;
    setErro(false);
    entregar(id, (x) => vivo && setAndamento(x)).then(
      (e) => vivo && setEntrega(e),
      () => vivo && setErro(true),
    );
    return () => {
      vivo = false;
    };
  }, [id, vez]);

  const todas = useMemo(() => (entrega ? [...(temSituacao ? [SITUACAO] : []), ...entrega.colunas] : []), [entrega, temSituacao]);
  const contas = useMemo(() => {
    const n = new Map<EstadoDoLead, number>();
    for (const t of entrega?.etiquetas ?? []) n.set(de(t), (n.get(de(t)) ?? 0) + 1);
    return n;
  }, [entrega, de]);

  if (erro) return <Falha mensagem="Não foi possível preparar o arquivo." aoTentar={() => setVez((v) => v + 1)} />;
  if (!entrega) {
    return (
      <>
        <p role="status">Preparando as empresas: {Math.round(andamento * 100)}%</p>
        <Carregando linhas={2} />
      </>
    );
  }
  const linhas = situacao ? (contas.get(situacao) ?? 0) : entrega.etiquetas.length;
  const nColunas = todas.length - todas.filter((c) => fora.has(c)).length;
  const alternar = (c: string) =>
    setFora((f) => {
      const n = new Set(f);
      if (!n.delete(c)) n.add(c);
      return n;
    });

  return (
    <>
      <fieldset className="formatos">
        <legend className="so-leitor">Formato</legend>
        {(["xlsx", "csv"] as const).map((f) => (
          <label key={f}>
            <input type="radio" name="formato" checked={formato === f} onChange={() => setFormato(f)} />
            {f === "xlsx" ? "Excel" : "CSV"}
          </label>
        ))}
      </fieldset>
      {temSituacao && (
        <label className="grupo">
          Quais empresas
          <select className="campo" value={situacao} onChange={(e) => setSituacao(e.target.value as EstadoDoLead | "")}>
            <option value="">Todas ({entrega.etiquetas.length})</option>
            {ESTADOS_DO_LEAD.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nome} ({contas.get(x.id) ?? 0})
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="grupo">
        <legend>Colunas</legend>
        <div className="fichas">
          <button type="button" aria-pressed={!fora.size} onClick={() => setFora(new Set())}>
            Todas
          </button>
          <button
            type="button"
            aria-pressed={todas.every((c) => SO_CONTATO.has(c) !== fora.has(c))}
            onClick={() => setFora(new Set(todas.filter((c) => !SO_CONTATO.has(c))))}
          >
            Só contato
          </button>
        </div>
        <div className="exportar-colunas" tabIndex={0} role="group" aria-label="Colunas do arquivo">
          {todas.map((c) => (
            <label key={c} className="marcar">
              <input type="checkbox" checked={!fora.has(c)} onChange={() => alternar(c)} />
              {c}
            </label>
          ))}
        </div>
      </fieldset>
      <p role="status">
        O arquivo sai com <strong>{plural(linhas, "linha", "linhas")}</strong> e {plural(nColunas, "coluna", "colunas")}.
        {entrega.compra.qtd > entrega.etiquetas.length && ` ${empresas(entrega.compra.qtd - entrega.etiquetas.length)} desta compra pediu para sair da base e não entra.`}
      </p>
      <button
        type="button"
        className="botao botao-grande"
        disabled={!linhas || !nColunas}
        onClick={() => {
          salvar(recortarEntrega(entrega, new Set(todas.filter((c) => !fora.has(c))), (t) => nomeDoEstado(de(t)), (t) => !situacao || de(t) === situacao), formato);
          aoFechar();
        }}
      >
        Baixar {formato === "xlsx" ? "Excel" : "CSV"}
      </button>
    </>
  );
}
