import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { NomeIcone } from "../../componentes/Icone";
import { Icone } from "../../componentes/Icone";
import { avisar, Carregando, Dados, Etiqueta, Falha, Numeros, type Tom } from "../../componentes/ui";
import { api, ErroApi, mensagemDe } from "../../lib/api";
import { numero, plural } from "../../lib/formato";
import {
  achadosDe,
  achadosNaUf,
  diaBrasilia,
  diaCurto,
  duracao,
  horaBrasilia,
  pctFino,
  quando,
  repetirEnquantoVisivel,
  resumoDoHistorico,
  serieDiaria,
  type Fluxo,
  type FrenteRobo,
  type PainelRobos,
} from "../../lib/robos";
import { LinkPublico } from "./comum";
import { GraficoAcumulado } from "./GraficoAcumulado";

const INTERVALO_MS = 60_000;

const SITUACAO: Record<string, [nome: string, tom: Tom, icone: NomeIcone]> = {
  rodando: ["Rodando agora", "azul", "repetir"],
  ok: ["Tudo certo", "certo", "certo"],
  erro: ["Com erro", "erro", "alerta"],
  atrasado: ["Atrasado", "atencao", "relogio"],
  desligada: ["Desligada", "neutro", "tracinho"],
  nunca_rodou: ["Nunca rodou", "neutro", "relogio"],
  // Estados que os robôs gravam por UF e por execução.
  parcial: ["Terminou em parte", "atencao", "alerta"],
  bloqueada: ["Fonte bloqueou", "erro", "alerta"],
  quebrada: ["Autoteste falhou", "erro", "alerta"],
  sem_informacao: ["Sem informação", "neutro", "tracinho"],
};
function Situacao({ id }: { id: string }) {
  const [nome, tom, icone] = SITUACAO[id] ?? [id, "neutro", "tracinho"];
  return (
    <Etiqueta tom={tom} icone={icone}>
      {nome}
    </Etiqueta>
  );
}

const CONCLUSAO: Record<string, string> = {
  success: "terminou bem",
  failure: "falhou",
  cancelled: "foi cancelada",
  timed_out: "passou do tempo",
  skipped: "foi pulada",
  neutral: "terminou",
  startup_failure: "não conseguiu começar",
  action_required: "espera uma ação sua",
};
const EVENTO: Record<string, string> = { schedule: "pela agenda", workflow_dispatch: "manual" };
const NIVEIS: Record<string, string> = { 1: "Endereço", 2: "Rua", 3: "CEP", 4: "Bairro", 5: "Município" };

/** Barra de progresso com o texto do que está sendo medido. Sem denominador não há barra, só o texto. */
function Progresso({ nome, texto, valor, todo, limite = false }: { nome: string; texto: ReactNode; valor: number; todo: number; /** É um teto de uso: perto do fim vira aviso. */ limite?: boolean }) {
  const perto = limite && todo > 0 && valor >= todo * 0.8;
  return (
    <div className="evo-progresso">
      <p>
        <span>{texto}</span>
        {todo > 0 && (
          <strong>
            {perto && "Perto do teto: "}
            {pctFino(valor, todo)}
          </strong>
        )}
      </p>
      {todo > 0 && (
        <span
          className={`barra${perto ? " barra-alerta" : ""}`}
          role="progressbar"
          aria-label={nome}
          aria-valuemin={0}
          aria-valuemax={todo}
          aria-valuenow={Math.min(valor, todo)}
          aria-valuetext={`${numero(valor)} de ${numero(todo)}, ${pctFino(valor, todo)}`}
        >
          {valor > 0 && <i style={{ width: `${Math.min(100, (100 * valor) / todo)}%` }} />}
        </span>
      )}
    </div>
  );
}

/** Evolução dos dados e trabalho dos robôs. Atualiza sozinha enquanto está à vista. */
export function Evolucao({ aoPerderSessao }: { aoPerderSessao: () => void }) {
  const [p, setP] = useState<PainelRobos | null>(null);
  const [erro, setErro] = useState("");
  const [buscando, setBuscando] = useState(false);
  const pedindo = useRef(false);
  const aberta = useRef(true);
  const ultimo = useRef(0);
  const perder = useRef(aoPerderSessao);
  perder.current = aoPerderSessao;

  const carregar = useCallback((pedido = false) => {
    if (pedindo.current) return;
    pedindo.current = true;
    if (pedido) setBuscando(true);
    api<PainelRobos>("/api/admin/robos-painel")
      .then(
        (r) => {
          if (!aberta.current) return;
          // O servidor guarda a resposta por um minuto: sem este aviso o botão pareceria quebrado.
          if (pedido) avisar(r.gerado_em === ultimo.current ? `Estes já são os números mais recentes. O servidor renova a cada ${r.cache_s} s.` : "Números atualizados.");
          ultimo.current = r.gerado_em;
          setP(r);
          setErro("");
        },
        (e) => {
          if (!aberta.current) return;
          if (e instanceof ErroApi && (e.status === 401 || e.status === 403)) perder.current();
          else setErro(mensagemDe(e));
        },
      )
      .finally(() => {
        pedindo.current = false;
        if (aberta.current) setBuscando(false);
      });
  }, []);

  useEffect(() => {
    aberta.current = true;
    carregar();
    const parar = repetirEnquantoVisivel(carregar, INTERVALO_MS);
    return () => {
      aberta.current = false;
      parar();
    };
  }, [carregar]);

  if (!p) return erro ? <Falha mensagem={erro} aoTentar={() => carregar(true)} /> : <Carregando texto="Carregando a evolução dos robôs" linhas={5} />;
  return (
    <div className="evo">
      <header className="evo-topo">
        <div>
          <h2>Evolução e robôs</h2>
          <p className="apagado">
            Atualizado às {horaBrasilia(p.gerado_em)}. Renova sozinho a cada minuto. Horários de Brasília.
          </p>
        </div>
        <button type="button" className="botao botao-claro" disabled={buscando} onClick={() => carregar(true)}>
          <Icone nome="repetir" /> {buscando ? "Atualizando…" : "Atualizar"}
        </button>
      </header>
      {erro && <Falha mensagem={`Não deu para atualizar: ${erro} Os números abaixo são das ${horaBrasilia(p.gerado_em)}.`} aoTentar={() => carregar(true)} />}
      <ConteudoEvolucao p={p} />
    </div>
  );
}

export function ConteudoEvolucao({ p }: { p: PainelRobos }) {
  const { progresso: t, gerado_em: agora } = p;
  return (
    <>
      {!p.github.ok && (
        <p className="nota nota-atencao">
          <Icone nome="alerta" />
          <span>O GitHub não respondeu{p.github.erro ? ` (${p.github.erro})` : ""}. As execuções dos robôs ficam sem informação até ele voltar; as frentes mostram só o que foi gravado no banco do site.</span>
        </p>
      )}
      <Numeros
        itens={[
          ["Empresas no banco do site", numero(t.empresas_no_d1), `${pctFino(t.empresas_no_d1, t.base_a_venda)} da base à venda`],
          ["Sites", numero(t.sites), "encontrados"],
          ["Cardápios", numero(t.cardapios), "encontrados"],
          ["Notas", numero(t.notas), "de avaliação encontradas"],
          ["Geocodificadas", numero(t.geo.gravadas), "pelo Nominatim"],
          ["Base à venda", numero(t.base_a_venda), "empresas na carga atual"],
        ]}
      />
      <section className="evo-secao">
        <h2>Robôs</h2>
        <div className="evo-cartoes">
          {p.fluxos.map((f) => (
            <CartaoFluxo key={f.id} f={f} agora={agora} github={p.github.ok} />
          ))}
        </div>
      </section>
      <section className="evo-secao">
        <h2>Frentes</h2>
        <p className="apagado">
          O que cada frente fez na última rodada e no total. Os robôs só visitam as atividades escolhidas e não tratam empresário individual, então a
          cobertura da base à venda não chega a 100%.
        </p>
        <div className="evo-cartoes">
          {p.frentes.map((f) => (
            <CartaoFrente key={f.frente} f={f} p={p} />
          ))}
        </div>
      </section>
      <PorEstado p={p} />
      <NoTempo p={p} />
      <Cotas p={p} />
      <Recentes p={p} />
    </>
  );
}

function CartaoFluxo({ f, agora, github }: { f: Fluxo; agora: number; github: boolean }) {
  const { ultima: u } = f;
  // Sem o GitHub, o servidor responde "nunca rodou" por não saber. A tela não repete isso como fato.
  const semInformacao = !github && !u && f.situacao === "nunca_rodou";
  return (
    <article className="cartao bloco">
      <header>
        <h3>{f.nome}</h3>
        <Situacao id={semInformacao ? "sem_informacao" : f.situacao} />
      </header>
      <Dados
        itens={[
          ["Rodando há", f.rodando_desde !== null && `${duracao(agora - f.rodando_desde)} (desde ${quando(f.rodando_desde, agora)})`],
          [
            "Última execução",
            u ? (
              <>
                {quando(u.inicio, agora)}, {CONCLUSAO[u.conclusao ?? ""] ?? u.conclusao ?? "sem conclusão"}
                {u.fim !== null && ` em ${duracao(u.fim - u.inicio)}`}. <LinkPublico url={u.url}>Ver no GitHub</LinkPublico>
              </>
            ) : semInformacao ? (
              "O GitHub não respondeu"
            ) : f.rodando_desde !== null ? (
              "Nenhuma terminada ainda"
            ) : (
              "Nenhuma na lista recente do GitHub"
            ),
          ],
          ["Próxima prevista", quando(f.proxima, agora)],
          ["Agenda", f.agenda],
        ]}
      />
      {f.historico.length > 0 && (
        <details>
          <summary>{resumoDoHistorico(f.historico)}</summary>
          <ul className="evo-historico">
            {f.historico.map((h) => (
              <li key={`${h.inicio}-${h.evento}`}>
                {quando(h.inicio, agora)}: {h.status !== "completed" ? "em andamento" : (CONCLUSAO[h.conclusao ?? ""] ?? h.conclusao ?? "sem conclusão")}
                {h.fim !== null && ` em ${duracao(h.fim - h.inicio)}`}
                {EVENTO[h.evento] && <span className="apagado"> · {EVENTO[h.evento]}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

function CartaoFrente({ f, p }: { f: FrenteRobo; p: PainelRobos }) {
  const agora = p.gerado_em;
  const r = f.ultima_rodada;
  const t = p.progresso.frentes.find((x) => x.frente === f.frente);
  const achados = t && achadosDe(f.frente, t.achados, t.verificadas, t.empresas_no_d1);
  const { geo, base_a_venda } = p.progresso;
  const ehGeo = f.frente === "G";
  return (
    <article className="cartao bloco">
      <header>
        <h3>{f.nome}</h3>
        <Situacao id={f.situacao} />
      </header>
      <Dados
        itens={[
          ["Último aviso", f.ultimo_aviso !== null ? quando(f.ultimo_aviso, agora) : "Nenhum ainda"],
          ["Próxima prevista", quando(f.proxima, agora)],
        ]}
      />
      <h4>Última rodada{r.ufs.length > 0 && ` (${r.ufs.join(", ")})`}</h4>
      {f.ultimo_aviso === null ? (
        <p className="apagado">O robô ainda não avisou nenhuma rodada.</p>
      ) : (
        <>
          <Progresso nome={`${f.nome}: processadas na última rodada`} texto={`${numero(r.feitos)} processadas de ${numero(r.fila)} na fila`} valor={r.feitos} todo={r.fila} />
          {ehGeo ? (
            <Progresso nome="Geocodificação: melhoradas na última rodada" texto={`${numero(geo.ultima_rodada_melhorados)} melhoradas de ${numero(geo.ultima_rodada_processados)} processadas (último aviso de cada estado)`} valor={geo.ultima_rodada_melhorados} todo={geo.ultima_rodada_processados} />
          ) : (
            <p>{plural(r.achados, "achado", "achados")}</p>
          )}
          {r.erros > 0 && <p className="evo-erros">{plural(r.erros, "erro", "erros")}</p>}
        </>
      )}
      <h4>No total</h4>
      {t && achados && (
        <>
          <Progresso nome={`${f.nome}: verificadas no banco do site`} texto={`${plural(t.verificadas, "verificada", "verificadas")} de ${plural(t.empresas_no_d1, "empresa", "empresas")} no banco do site`} valor={t.verificadas} todo={t.empresas_no_d1} />
          <Progresso nome={`${f.nome}: achados`} texto={achados.texto} valor={t.achados} todo={achados.todo} />
          <Progresso nome={`${f.nome}: cobertura da base à venda`} texto={`${plural(t.verificadas, "verificada", "verificadas")} de ${numero(t.base_a_venda)} à venda no Brasil`} valor={t.verificadas} todo={t.base_a_venda} />
        </>
      )}
      {ehGeo && (
        <>
          <Progresso nome="Geocodificação: cobertura da base à venda" texto={`${plural(geo.gravadas, "empresa geocodificada", "empresas geocodificadas")} de ${numero(base_a_venda)} à venda no Brasil`} valor={geo.gravadas} todo={base_a_venda} />
          {geo.gravadas > 0 && (
            <p className="apagado">
              Precisão:{" "}
              {Object.entries(geo.por_nivel)
                .map(([n, q]) => `${NIVEIS[n] ?? `nível ${n}`} ${numero(q)}`)
                .join(" · ")}
            </p>
          )}
        </>
      )}
      {f.por_uf.length > 0 && (
        <details>
          <summary>
            {Object.entries(f.estados_por_uf)
              .map(([e, q]) => `${plural(q, "estado", "estados")}: ${(SITUACAO[e]?.[0] ?? e).toLocaleLowerCase("pt-BR")}`)
              .join(", ")}
          </summary>
          <div className="rolagem" tabIndex={0} role="region" aria-label={`${f.nome}, por estado`}>
            <table>
              <thead>
                <tr>
                  {["UF", "Situação", "Fila", "Feitos", "Achados", "Erros", "Bloqueios", "Último aviso"].map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {f.por_uf.map((u) => (
                  <tr key={u.uf}>
                    <td>{u.uf || "Brasil"}</td>
                    <td>
                      <Situacao id={u.estado} />
                    </td>
                    {[u.fila, u.feitos, u.achados, u.erros, u.bloqueios].map((v, i) => (
                      <td key={i}>{numero(v)}</td>
                    ))}
                    <td>{quando(u.atualizado_em, agora)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </article>
  );
}

function PorEstado({ p }: { p: PainelRobos }) {
  const [frente, setFrente] = useState("B");
  const { por_uf: ufs, frentes } = p.progresso;
  return (
    <section className="cartao bloco">
      <header className="evo-com-campo">
        <h2>Progresso por estado</h2>
        <label>
          Frente
          <select className="campo" value={frente} onChange={(e) => setFrente(e.target.value)}>
            {frentes.map((f) => (
              <option key={f.frente} value={f.frente}>
                {f.nome}
              </option>
            ))}
            <option value="G">{p.frentes.find((f) => f.frente === "G")?.nome ?? "G · Geocodificação"}</option>
          </select>
        </label>
      </header>
      <p className="apagado">Só aparecem os estados em que os robôs já gravaram alguma empresa.</p>
      {!ufs.length && <p>Nenhum estado com dados ainda.</p>}
      <ul className="evo-estados">
        {ufs.map((u) => {
          const base = u.base_a_venda ?? 0;
          if (frente === "G") {
            return (
              <li key={u.uf}>
                <h3>{u.uf}</h3>
                <Progresso nome={`${u.uf}: geocodificadas`} texto={`${plural(u.geo, "geocodificada", "geocodificadas")} de ${base ? `${numero(base)} à venda` : "base sem contagem"}`} valor={u.geo} todo={base} />
              </li>
            );
          }
          const feitas = u.verificadas[frente] ?? 0;
          const achou = achadosNaUf(u, frente);
          const achados = achou === null ? null : achadosDe(frente, achou, feitas, u.empresas_no_d1);
          return (
            <li key={u.uf}>
              <h3>{u.uf}</h3>
              <Progresso nome={`${u.uf}: verificadas na frente ${frente}`} texto={`${plural(feitas, "verificada", "verificadas")} de ${numero(u.empresas_no_d1)} no banco do site`} valor={feitas} todo={u.empresas_no_d1} />
              {achados && <Progresso nome={`${u.uf}: achados na frente ${frente}`} texto={achados.texto} valor={achou!} todo={achados.todo} />}
              <Progresso nome={`${u.uf}: cobertura da base à venda na frente ${frente}`} texto={`${plural(feitas, "verificada", "verificadas")} de ${base ? `${numero(base)} à venda` : "base sem contagem"}`} valor={feitas} todo={base} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const SERIES = [
  ["sites", "Sites"],
  ["cardapios", "Cardápios"],
  ["notas", "Notas"],
  ["geo", "Empresas geocodificadas"],
] as const;

function NoTempo({ p }: { p: PainelRobos }) {
  const [escolhido, setEscolhido] = useState<number | null>(null);
  const serie = serieDiaria(p.evolucao, diaBrasilia(p.gerado_em));
  return (
    <section className="cartao bloco">
      <h2>Evolução no tempo</h2>
      <p className="apagado">{p.evolucao_nota} Cada gráfico tem a própria escala.</p>
      <div className="evo-graficos">
        {SERIES.map(([campo, nome]) => (
          <GraficoAcumulado key={campo} nome={nome} pontos={serie.map((d) => ({ dia: d.dia, valor: d[campo] }))} escolhido={escolhido} aoEscolher={setEscolhido} />
        ))}
      </div>
      <details>
        <summary>Ver os números por dia</summary>
        <div className="rolagem" tabIndex={0} role="region" aria-label="Acumulado por dia">
          <table>
            <thead>
              <tr>
                <th>Dia</th>
                <th>Empresas</th>
                {SERIES.map(([c, nome]) => (
                  <th key={c}>{nome}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...serie].reverse().map((d) => (
                <tr key={d.dia}>
                  <td>{diaCurto(d.dia)}</td>
                  <td>{numero(d.empresas)}</td>
                  {SERIES.map(([c]) => (
                    <td key={c}>{numero(d[c])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Cotas({ p }: { p: PainelRobos }) {
  const { cotas: c, gerado_em: agora } = p;
  const d1 = (nome: string, verbo: string, x: { usado: number; teto: number; gratis: number }) => (
    <li>
      <h3>{nome}</h3>
      <Progresso limite nome={nome} texto={`${numero(x.usado)} linhas ${verbo} hoje, de ${numero(x.teto)}`} valor={x.usado} todo={x.teto} />
      <p className="apagado">Teto do Geo Market: {pctFino(x.teto, x.gratis)} das {numero(x.gratis)} grátis por dia. Zera às 21h de Brasília.</p>
    </li>
  );
  const mensal = (nome: string, x: { usadas_mes: number; limite_mes: number }) => (
    <li>
      <h3>{nome}</h3>
      {c.contadores_em === null ? (
        <p>Os robôs ainda não avisaram o uso. Limite: {numero(x.limite_mes)} por mês.</p>
      ) : (
        <>
          <Progresso limite nome={nome} texto={`${numero(x.usadas_mes)} consultas no mês, de ${numero(x.limite_mes)}`} valor={x.usadas_mes} todo={x.limite_mes} />
          <p className="apagado">Contador avisado {quando(c.contadores_em, agora)}.</p>
        </>
      )}
    </li>
  );
  const buscas = c.gemini_d.buscas_ultimo_aviso;
  return (
    <section className="cartao bloco">
      <h2>Cotas</h2>
      <ul className="evo-estados evo-cotas">
        {d1("Banco (D1): gravações", "gravadas", c.d1_escritas)}
        {d1("Banco (D1): leituras", "lidas", c.d1_leituras)}
        <li>
          <h3>Nominatim</h3>
          <Progresso limite nome="Nominatim" texto={`${plural(c.nominatim.gravadas_hoje, "empresa gravada", "empresas gravadas")} hoje, de cerca de ${numero(c.nominatim.limite_dia)} consultas por dia`} valor={c.nominatim.gravadas_hoje} todo={c.nominatim.limite_dia} />
          <p>{numero(c.nominatim.processados_ultima_rodada_hoje)} processadas na última rodada de hoje.</p>
          <p className="apagado">{c.nominatim.nota}</p>
        </li>
        {mensal("Tavily", c.tavily)}
        {mensal("Common Crawl", c.common_crawl)}
        <li>
          <h3>Gemini e Groq (notas, frente D)</h3>
          <p>
            Buscas no último aviso: Gemini {numero(buscas.google_gemini ?? 0)}, Groq {numero(buscas.groq_compound ?? 0)}.
          </p>
          <p>{c.gemini_d.bloqueios.length ? `Bloqueios: ${c.gemini_d.bloqueios.join(", ")}.` : "Nenhum bloqueio avisado."}</p>
          <p className="apagado">O servidor não informa um teto para estas buscas, por isso não há barra.</p>
        </li>
      </ul>
    </section>
  );
}

function Recentes({ p }: { p: PainelRobos }) {
  return (
    <section className="cartao bloco">
      <h2>Últimas execuções gravadas</h2>
      <p className="apagado">O que o enriquecimento registrou no banco do site. Os detalhes de cada uma estão na aba Robôs.</p>
      {p.execucoes.length ? (
        <div className="rolagem" tabIndex={0} role="region" aria-label="Últimas execuções gravadas">
          <table>
            <thead>
              <tr>
                {["Início", "UF", "Situação", "Duração", "Achados por frente"].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.execucoes.slice(0, 10).map((e) => (
                <tr key={`${e.id}-${e.uf}`}>
                  <td>{quando(e.inicio, p.gerado_em)}</td>
                  <td>{e.uf || "Brasil"}</td>
                  <td>
                    <Situacao id={e.estado} />
                  </td>
                  <td>{e.fim !== null ? duracao(e.fim - e.inicio) : "em andamento"}</td>
                  <td>{e.frentes.map((f) => `${f.frente} ${numero(f.achados)}`).join(" · ") || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Nenhuma execução gravada ainda.</p>
      )}
    </section>
  );
}
