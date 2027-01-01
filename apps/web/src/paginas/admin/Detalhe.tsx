import { useState, type ReactNode } from "react";
import { Icone } from "../../componentes/Icone";
import { avisar, Carregando, Dados, Estrelas, Etiqueta, Falha, PrecisaoGeo, SituacaoFrente } from "../../componentes/ui";
import { api, mensagemDe } from "../../lib/api";
import { capitalizar, dataHora, numero, PORTES, reais } from "../../lib/formato";
import { useRecurso } from "../../lib/recurso";
import { cnpjFormatado, LinkPublico } from "./comum";
import type { EmpresaResumida, Tipo } from "./Empresas";

type Evidencia = { termo: string; pontos: number; onde: string };
type Frente = { frente: string; nome: string; estado: string; fonte: string | null; endereco: string | null; em: number | null; motivo: string | null; dados: Record<string, unknown> };
type Ficha = Omit<EmpresaResumida, "subtipo"> & {
  atividade: string | null;
  base: string;
  cadastro: {
    razao: string;
    fantasia: string;
    inicio: string;
    porte: string;
    matriz: boolean;
    unidades: number;
    telefones: string[];
    email: string | null;
    contato_do_contador: boolean;
    endereco: string | null;
    bairro: string | null;
    cep: string | null;
  } | null;
  cadastro_indisponivel: string | null;
  subtipo: Tipo & {
    correcao: { por: string; em: number } | null;
    revisar: boolean;
    explicacao: string;
    evidencias: Evidencia[];
    ambiguo: boolean;
    candidatos: Array<{ id: number; nome: string; pontos: number }>;
    permitidos: Array<{ id: number; nome: string }>;
  };
  frentes: Frente[];
  geo?: { lat: number; lon: number; nivel: number; precisao: string; fonte: string; atualizado_em: number } | null;
  pedido: { em: number; atendido_em: number | null } | null;
};

/** Tudo o que as frentes A a D trouxeram de uma empresa, com a correção do tipo e o pedido de reprocessamento. */
export function Detalhe({ cnpj, aoCorrigir }: { cnpj: string; aoCorrigir: () => void }) {
  const [vez, setVez] = useState(0);
  const { dados } = useRecurso(`admin-empresa:${cnpj}:${vez}`, () => api<Ficha>(`/api/admin/empresas/${cnpj}`).catch((e) => ({ erro: mensagemDe(e) })));
  const [pedindo, setPedindo] = useState(false);
  if (!dados) return <Carregando texto="Abrindo a empresa" linhas={4} />;
  if ("erro" in dados) return <Falha mensagem={dados.erro} aoTentar={() => setVez((v) => v + 1)} />;
  const e = dados;
  const c = e.cadastro;
  const esperando = e.pedido && !e.pedido.atendido_em;
  return (
    <article className="detalhe">
      <header>
        <h3>{c?.fantasia || c?.razao || e.nome || "Sem nome"}</h3>
        <p>
          {cnpjFormatado(e.cnpj)} · {[e.cidade, e.uf].filter(Boolean).join(", ")}
        </p>
        <p className="apagado">
          {e.atividade ?? "Atividade não informada"} · CNAE {e.cnae} · base {e.base}
        </p>
        <div className="perfil-badges">
          {e.nota != null && (
            <Estrelas
              nota={e.nota}
              avaliacoes={e.avaliacoes}
              fonte={e.frentes.find((x) => x.frente === "D")?.fonte}
              url={e.frentes.find((x) => x.frente === "D")?.endereco}
            />
          )}
          {e.geo && <PrecisaoGeo nivel={e.geo.nivel} fonte={e.geo.fonte} />}
        </div>
      </header>

      <TipoDeNegocio
        e={e}
        aoMudar={() => {
          setVez((v) => v + 1);
          aoCorrigir();
        }}
      />

      <section>
        <h3>Frentes de enriquecimento</h3>
        <ol className="linha-do-tempo">
          {e.frentes.map((f) => (
            <li key={f.frente} className={f.estado === "achou" || f.estado === "nao_achou" ? "feito" : f.estado === "erro" || f.estado === "bloqueada" ? "falhou" : ""}>
              <strong>
                {f.frente}. {f.nome}
              </strong>
              <SituacaoFrente situacao={f.estado === "achou" && f.frente === "A" && (e.sancao === "sim" || e.divida === "sim") ? "atencao" : f.estado} texto={f.frente === "A" ? regularidade(e, f) : undefined} />
              <p className="apagado">
                {[f.fonte && `Fonte: ${f.fonte}`, f.em && dataHora(f.em)].filter(Boolean).join(" · ") || "Nenhum robô passou por aqui ainda."}
              </p>
              {f.motivo && <p>Motivo: {f.motivo}</p>}
              {f.endereco && (
                <p>
                  Endereço lido: <LinkPublico url={f.endereco} />
                </p>
              )}
              <DadosDaFrente dados={f.dados} />
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="botao botao-claro"
          disabled={pedindo || Boolean(esperando)}
          onClick={() => {
            setPedindo(true);
            api(`/api/admin/empresas/${cnpj}/reprocessar`, {})
              .then(
                () => {
                  avisar("Pedido registrado. O robô refaz na próxima execução.");
                  setVez((v) => v + 1);
                },
                (x) => avisar(mensagemDe(x)),
              )
              .finally(() => setPedindo(false));
          }}
        >
          <Icone nome="repetir" /> {esperando ? `Na fila desde ${dataHora(e.pedido!.em)}` : "Reprocessar esta empresa"}
        </button>
      </section>

      <section>
        <h3>Cadastro na Receita Federal</h3>
        {c ? (
          <>
            <Dados
              itens={[
                ["Razão social", c.razao],
                ["Nome fantasia", c.fantasia],
                ["Abertura", c.inicio.replace(/^(\d{4})(\d{2})(\d{2})$/, "$3/$2/$1")],
                ["Porte", PORTES[c.porte] ?? "Não informado"],
                ["Unidades", `${numero(c.unidades)}, ${c.matriz ? "esta é a matriz" : "esta é filial"}`],
                ["Telefones", c.telefones.join(" · ")],
                ["E-mail", c.email],
                ["Endereço", [c.endereco && capitalizar(c.endereco), c.bairro && capitalizar(c.bairro), c.cep].filter(Boolean).join(" · ")],
              ]}
            />
            {c.contato_do_contador && (
              <p className="nota nota-atencao">
                <Icone nome="alerta" /> O contato parece ser do contador.
              </p>
            )}
          </>
        ) : (
          <p className="nota">{e.cadastro_indisponivel}</p>
        )}
      </section>
    </article>
  );
}

function regularidade(e: Ficha, f: Frente): string | undefined {
  if (f.estado !== "achou" && f.estado !== "nao_achou") return undefined;
  const dizer = (v: string, nome: string) => (v === "sim" ? `${nome}: consta` : v === "nao" ? `${nome}: não consta` : `${nome}: não verificada`);
  return `${dizer(e.sancao, "Sanção")} · ${dizer(e.divida, "Dívida ativa")}`;
}

const ORIGEM: Record<string, string> = { fantasia: "nome fantasia", razao: "razão social", cnae: "atividade", site: "site", ia: "IA", admin: "correção manual" };

function TipoDeNegocio({ e, aoMudar }: { e: Ficha; aoMudar: () => void }) {
  const s = e.subtipo;
  // Sem tipo e sem correção, nada vem marcado: confirmar "Nenhum destes" tem de ser uma escolha.
  const [escolha, setEscolha] = useState(s.id || s.correcao ? String(s.id) : "");
  const [salvando, setSalvando] = useState(false);
  const salvar = async (subtipo: number | null) => {
    setSalvando(true);
    try {
      await api(`/api/admin/empresas/${e.cnpj}/subtipo`, { subtipo });
      avisar(subtipo === null ? "Correção desfeita." : "Tipo corrigido. Vale na próxima carga da base.");
      aoMudar();
    } catch (x) {
      avisar(mensagemDe(x));
      setSalvando(false);
    }
  };
  return (
    <section className="cartao bloco tipo-admin">
      <header>
        <h3>{s.nome}</h3>
        {s.correcao ? (
          <Etiqueta tom="azul" icone="editar">Corrigido à mão</Etiqueta>
        ) : (
          <Etiqueta tom={s.confianca >= 80 ? "certo" : s.confianca >= 60 ? "azul" : "atencao"} icone={s.confianca >= 60 ? "certo" : "alerta"}>
            {s.id ? `${s.confianca}% pela ${ORIGEM[s.origem] ? `fonte ${ORIGEM[s.origem]}` : "regra"}` : "Sem tipo"}
          </Etiqueta>
        )}
      </header>
      <p>
        <strong>Por que:</strong> {s.explicacao}
      </p>
      {s.correcao && <p className="apagado">Corrigido em {dataHora(s.correcao.em)}.</p>}
      {s.ambiguo && <p className="nota nota-atencao">Mais de um tipo combina com o nome. Confira os candidatos.</p>}
      {s.candidatos.length > 0 && (
        <div className="fichas" role="group" aria-label="Candidatos">
          {s.candidatos.slice(0, 5).map((x) => (
            <button key={x.id} type="button" aria-pressed={escolha === String(x.id)} disabled={salvando} onClick={() => setEscolha(String(x.id))}>
              {x.nome} ({x.pontos})
            </button>
          ))}
        </div>
      )}
      {s.permitidos.length > 0 ? (
        <div className="comparar">
          <label className="grupo">
            Tipo certo
            <select className="campo" value={escolha} disabled={salvando} onChange={(x) => setEscolha(x.target.value)}>
              {escolha === "" && <option value="">Escolha</option>}
              <option value="0">Nenhum destes</option>
              {s.permitidos.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nome}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="botao" disabled={salvando || escolha === ""} onClick={() => void salvar(Number(escolha))}>
            {escolha === String(s.id) && !s.correcao ? "Confirmar" : "Salvar"}
          </button>
        </div>
      ) : (
        <p className="apagado">Esta atividade não tem tipos de negócio cadastrados.</p>
      )}
      {s.correcao && (
        <button type="button" className="botao botao-claro" disabled={salvando} onClick={() => void salvar(null)}>
          Desfazer a correção
        </button>
      )}
    </section>
  );
}

const NOMES: Record<string, string> = {
  listas: "Listas em que consta",
  instagram: "Instagram",
  facebook: "Facebook",
  link_bio: "Link na bio",
  cardapio_link: "Cardápio ou delivery",
  horario: "Horário",
  tecnologia: "Tecnologia do site",
  resumo: "Resumo",
  cozinha: "Cozinha",
  diferenciais: "Diferenciais",
  preco: "Preços",
  origem: "Lido de",
  nota: "Nota de clientes",
  avaliacoes: "Avaliações",
  nota_ra: "Nota em reclamações",
  nota_fonte: "De onde vem a nota",
};
/** Já ditos no título da frente. */
const REPETIDOS = new Set(["sancao", "divida", "cardapio"]);

function escrever(v: unknown): ReactNode {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") return /^https?:\/\//i.test(v) ? <LinkPublico url={v} /> : v;
  if (typeof v === "number") return v.toLocaleString("pt-BR");
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") : null;
  const p = v as { min?: number; max?: number; mediana?: number };
  if (typeof p.min === "number" && typeof p.max === "number") return `${reais(p.min)} a ${reais(p.max)}${p.mediana ? `, mediana ${reais(p.mediana)}` : ""}`;
  return Object.entries(v)
    .filter(([, x]) => typeof x !== "object")
    .map(([k, x]) => `${k}: ${String(x)}`)
    .join(", ");
}

function DadosDaFrente({ dados }: { dados: Record<string, unknown> }) {
  const itens = (dados.cardapio as { itens?: Array<{ n: string; p?: number }> } | undefined)?.itens ?? [];
  const campos = Object.entries(dados).filter(([k]) => !REPETIDOS.has(k));
  return (
    <>
      {campos.length > 0 && <Dados itens={campos.map(([k, v]) => [NOMES[k] ?? k, escrever(v)] as const)} />}
      {itens.length > 0 && (
        <div className="rolagem cardapio-tabela" tabIndex={0} role="region" aria-label="Itens do cardápio">
          <table>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Preço</th>
              </tr>
            </thead>
            <tbody>
              {itens.map((x, i) => (
                <tr key={i}>
                  <td>{x.n}</td>
                  <td>{x.p === undefined ? "Sem preço" : reais(x.p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
