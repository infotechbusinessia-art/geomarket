import { useSearchParams } from "react-router-dom";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Icone } from "../componentes/Icone";
import { avisar, Carregando, Falha, Numeros } from "../componentes/ui";
import { api, ErroApi, mensagemDe } from "../lib/api";
import { dataHora, numero, reais } from "../lib/formato";
import { useConta } from "../lib/conta";
import { useRecurso } from "../lib/recurso";
import { Auditoria } from "./admin/Auditoria";
import { Barra, pct } from "./admin/comum";
import { Empresas } from "./admin/Empresas";
import { Evolucao } from "./admin/Evolucao";
import { Execucoes } from "./admin/Execucoes";
// Só o formato: nada do servidor entra no pacote do navegador.
import type { Painel } from "../../../api/src/admin/painel";
import "../estilo/conta.css";
import "../estilo/admin.css";

type Contadores = Record<string, number>;
const RECURSOS: Record<string, string> = {
  ai_neurons: "IA (neurons)",
  workers_requests: "Requisições",
  d1_reads: "Banco: linhas lidas",
  d1_writes: "Banco: linhas gravadas",
  kv_reads: "KV: leituras",
  kv_writes: "KV: gravações",
  r2_ops: "R2: operações",
};
const CONTAGENS: Array<[campo: string, nome: string]> = [
  ["telefone", "Com telefone"],
  ["telefone_contador", "Telefone repetido em 10 ou mais"],
  ["email", "Com e-mail"],
  ["email_proprio", "E-mail com domínio próprio"],
  ["local_rua", "Ponto no mapa (rua)"],
  ["local_bairro", "Só o bairro"],
  ["site", "Site no ar (Completo)"],
  ["redes", "Redes sociais"],
  ["cardapio", "Cardápio (Vertical)"],
  ["nota", "Nota de clientes (Vertical)"],
  ["sancao", "Com sanção (CEIS/CNEP)"],
  ["divida", "Com dívida ativa (PGFN)"],
  ["nova_no_mes", "Aberta no mês da base"],
];
const FONTES: Record<string, string> = {
  osm: "OpenStreetMap",
  sites: "Sites das empresas",
  google_maps: "Google Maps",
  reclame_aqui: "Reclame Aqui",
  instagram: "Instagram",
  consumidor_gov: "consumidor.gov.br",
};
const ESTADOS: Record<string, string> = {
  rodando: "Rodando",
  ok: "Terminou",
  erro: "Com erro",
  bloqueada: "Parou: bloqueio",
  desligada: "Desligada",
  quebrada: "Autoteste falhou",
  parcial: "Terminou em parte",
  nunca_rodou: "Nunca rodou",
};
const ABAS = [
  ["negocio", "Negócio"],
  ["base", "Base"],
  ["empresas", "Empresas"],
  ["robos", "Robôs"],
  ["evolucao", "Evolução e robôs"],
  ["saude", "Saúde"],
  ["auditoria", "Auditoria"],
] as const;
type Aba = (typeof ABAS)[number][0];

export function Admin() {
  const [filtros, setFiltros] = useState({ dias: "30", setor: "", uf: "" });
  const [params, setParams] = useSearchParams();
  const aba: Aba = ABAS.find(([id]) => id === params.get("aba"))?.[0] ?? "negocio";
  // Trocar de aba começa limpo: os filtros de uma não valem na outra.
  const setAba = (nova: Aba) => setParams(nova === "negocio" ? {} : { aba: nova });
  const [painel, setPainel] = useState<Painel | null>(null);
  const [entrada, setEntrada] = useState(false);
  const [erro, setErro] = useState("");

  const carregar = useCallback(() => {
    setErro("");
    api<Painel>(`/api/admin/painel?${new URLSearchParams(filtros)}`).then(
      (p) => {
        setPainel(p);
        setEntrada(false);
      },
      (e) => {
        if (e instanceof ErroApi && (e.status === 401 || e.status === 403)) setEntrada(true);
        else setErro(mensagemDe(e));
      },
    );
  }, [filtros]);
  useEffect(carregar, [carregar]);

  // O atalho "Admin" dos menus acompanha a sessão: some ao sair ou vencer e aparece ao entrar.
  const { admin, atualizar } = useConta();
  useEffect(() => {
    if (entrada && admin) atualizar();
  }, [entrada, admin, atualizar]);

  if (entrada) {
    return (
      <Entrada
        aoEntrar={() => {
          carregar();
          atualizar();
        }}
      />
    );
  }
  if (!painel) {
    return (
      <div className="pagina">
        <h1>Administração</h1>
        {erro ? <Falha mensagem={erro} aoTentar={carregar} /> : <Carregando linhas={5} />}
      </div>
    );
  }

  const mudar = (campo: keyof typeof filtros) => (e: React.ChangeEvent<HTMLSelectElement>) =>
    setFiltros((f) => ({ ...f, [campo]: e.target.value }));
  const exportar = (tabela: string) =>
    `/api/admin/exportar?${new URLSearchParams({ ...filtros, tabela })}`;

  return (
    <div className="pagina admin">
      <header className="admin-topo">
        <h1>Administração</h1>
        <button
          type="button"
          className="botao botao-claro"
          onClick={() =>
            api("/api/admin/sair", {}).then(
              () => {
                setPainel(null);
                setEntrada(true);
              },
              (e) => avisar(mensagemDe(e)),
            )
          }
        >
          Sair
        </button>
      </header>

      {erro && <Falha mensagem={erro} aoTentar={carregar} />}

      <div className="abas admin-abas" role="group" aria-label="Seções do painel">
        {ABAS.map(([id, nome]) => (
          <button
            key={id}
            type="button"
            aria-pressed={aba === id}
            ref={(el) => {
              // No celular as abas rolam: a ativa precisa estar à vista.
              if (el && aba === id && el.parentElement) el.parentElement.scrollLeft = el.offsetLeft - el.parentElement.offsetLeft - 48;
            }}
            onClick={() => setAba(id)}
          >
            {nome}
          </button>
        ))}
      </div>
      {(aba === "negocio" || aba === "base") && (
        <div className="admin-filtros">
          <label>
            Período
            <select className="campo" value={filtros.dias} onChange={mudar("dias")}>
              <option value="7">7 dias</option>
              <option value="30">30 dias</option>
              <option value="90">90 dias</option>
            </select>
          </label>
          <label>
            UF
            <select className="campo" value={filtros.uf} onChange={mudar("uf")}>
              <option value="">Todas</option>
              {painel.ufs.map((uf) => (
                <option key={uf}>{uf}</option>
              ))}
            </select>
          </label>
          <label>
            Setor (CNAE)
            <select className="campo" value={filtros.setor} onChange={mudar("setor")}>
              <option value="">Todos</option>
              {painel.setores.map((s) => (
                <option key={s.codigo} value={s.codigo}>
                  {s.codigo} {s.nome}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {aba === "negocio" && <Negocio p={painel} exportar={exportar} />}
      {aba === "base" && <Base p={painel} exportar={exportar} />}
      {aba === "empresas" && <Empresas />}
      {aba === "auditoria" && <Auditoria />}
      {aba === "robos" && <Robos p={painel} exportar={exportar} aoMudar={carregar} />}
      {aba === "evolucao" && <Evolucao aoPerderSessao={() => setEntrada(true)} />}
      {aba === "saude" && <Saude p={painel} exportar={exportar} aoMudar={carregar} />}
    </div>
  );
}

function Entrada({ aoEntrar }: { aoEntrar: () => void }) {
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [email, setEmail] = useState("");
  const { dados: acesso } = useRecurso("admin-acesso", () => api<{ email: boolean }>("/api/admin/acesso"));
  const pedir = () =>
    api("/api/admin/codigo", { email }).then(
      () => avisar("Se este e-mail tem acesso, o código chega em instantes."),
      (e) => setErro(mensagemDe(e)),
    );
  const enviar = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(e.currentTarget));
    setErro("");
    setEnviando(true);
    try {
      await api("/api/admin/entrar", dados);
      aoEntrar();
    } catch (falha) {
      setErro(mensagemDe(falha));
      setEnviando(false);
    }
  };
  return (
    <div className="pagina entrada">
      <h1>Administração</h1>
      <p className="secao-texto">Acesso só para o dono do portal.</p>
      <form className="cartao" onSubmit={enviar}>
        <label>
          E-mail
          <input
            className="campo"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {acesso?.email && (
          <button type="button" className="botao botao-claro" disabled={!email.includes("@")} onClick={pedir}>
            Receber código por e-mail
          </button>
        )}
        <label>
          Código de acesso
          <input className="campo" name="codigo" autoComplete="one-time-code" autoCapitalize="characters" required />
        </label>
        {erro && <Falha mensagem={erro} />}
        <button className="botao botao-grande" disabled={enviando}>
          {enviando ? "Entrando…" : "Entrar"}
        </button>
        <p className="apagado">
          {acesso?.email ? "Também vale o código mostrado no terminal ao fazer o deploy." : "O código aparece no terminal ao fazer o deploy e vale um login."}{" "}
          A sessão dura 7 dias neste navegador.
        </p>
      </form>
    </div>
  );
}

type Secao = { p: Painel; exportar: (tabela: string) => string };

const MAX_LINHAS = 15;

function Tabela({
  titulo,
  nota,
  colunas,
  linhas,
  csv,
  vazio = "Nada registrado no período.",
}: {
  titulo: string;
  nota?: string;
  colunas: string[];
  linhas: ReactNode[][];
  csv?: string;
  vazio?: string;
}) {
  const [todas, setTodas] = useState(false);
  return (
    <section className="cartao bloco">
      <header>
        <h2>{titulo}</h2>
        {csv && linhas.length > 0 && (
          <a className="botao botao-claro" href={csv} download aria-label={`Baixar CSV: ${titulo}`}>
            <Icone nome="compras" /> CSV
          </a>
        )}
      </header>
      {nota && <p className="apagado">{nota}</p>}
      {linhas.length ? (
        <div className="rolagem" tabIndex={0} role="region" aria-label={titulo}>
          <table>
            <thead>
              <tr>
                {colunas.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {linhas.slice(0, todas ? undefined : MAX_LINHAS).map((l, i) => (
                <tr key={i}>
                  {l.map((v, j) => (
                    <td key={j}>{typeof v === "number" ? numero(v) : v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="apagado">{vazio}</p>
      )}
      {!todas && linhas.length > MAX_LINHAS && (
        <button type="button" className="botao botao-claro" onClick={() => setTodas(true)}>
          Mostrar todas ({numero(linhas.length)})
        </button>
      )}
    </section>
  );
}

const diaCurto = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

function Negocio({ p, exportar }: Secao) {
  const n = p.negocio;
  const maior = Math.max(1, ...n.por_dia.map((d) => d.buscas));
  const ativos = n.por_dia.filter((d) => d.buscas || d.compras || d.contas).reverse();
  return (
    <>
      <p className="nota nota-atencao">
        Pagamentos são simulados: não houve receita. Os números incluem os testes feitos no site.
      </p>
      <Numeros
        itens={[
          ["Contas novas", numero(n.contas)],
          ["Buscas", numero(n.buscas)],
          ["Compras", numero(n.compras)],
          ["Empresas entregues", numero(n.empresas_entregues)],
          ["Créditos gastos", numero(n.creditos_gastos)],
          ["Créditos vendidos (Pix simulado)", numero(n.creditos_vendidos)],
          ["Valor de tabela simulado", reais(n.valor_simulado_centavos / 100)],
          ["Perguntas respondidas por IA", numero(n.perguntas_ia)],
        ]}
      />
      <section className="cartao bloco">
        <h2>Buscas por dia</h2>
        <div
          className="colunas"
          role="img"
          aria-label={`Buscas por dia nos últimos ${p.filtros.dias} dias: ${numero(n.buscas)} no total`}
        >
          {n.por_dia.map((d) => (
            <i key={d.dia} style={{ height: `${(100 * d.buscas) / maior}%` }} title={`${diaCurto(d.dia)}: ${d.buscas}`} />
          ))}
        </div>
        <p className="eixo">
          <span>{diaCurto(n.por_dia[0]!.dia)}</span>
          <span>{diaCurto(n.por_dia.at(-1)!.dia)}</span>
        </p>
      </section>
      <Tabela
        titulo="Movimento por dia"
        colunas={["Dia", "Buscas", "Contas", "Compras", "Empresas"]}
        linhas={ativos.map((d) => [diaCurto(d.dia), d.buscas, d.contas, d.compras, d.empresas])}
        csv={exportar("dias")}
      />
      <Tabela
        titulo="Buscas mais feitas"
        colunas={["Busca", "Vezes"]}
        linhas={n.buscas_top.map((b) => [b.busca, b.total])}
        csv={exportar("buscas")}
      />
      <Tabela
        titulo="Buscas sem resultado"
        nota="Mostram o que os clientes procuram e a base ainda não tem."
        colunas={["Busca", "Vezes"]}
        linhas={n.buscas_sem_resultado.map((b) => [b.busca, b.vazias])}
        csv={exportar("buscas_vazias")}
      />
    </>
  );
}

function Base({ p, exportar }: Secao) {
  if (!p.base) return <p className="nota nota-atencao">Nenhuma base foi publicada.</p>;
  const t = p.base.total as Contadores;
  const linha = (nome: string, c: Contadores, mei: number | null) => [
    nome,
    c.total!,
    mei ?? "-",
    pct(c.telefone!, c.total!),
    pct(c.email!, c.total!),
    pct(c.local_rua!, c.total!),
    pct(c.site!, c.total!),
    pct(c.nota!, c.total!),
  ];
  const colunas = ["", "À venda", "MEI", "Telefone", "E-mail", "Na rua", "Site", "Nota"];
  return (
    <>
      <p className="nota">
        Base {p.versao}, da Receita Federal. Telefone e e-mail são os informados à Receita, sem teste. Empresário individual conta em “à
        venda”, mas sai sem contato.
      </p>
      <Numeros
        itens={[
          ["À venda", numero(t.total!)],
          ["Empresários individuais entre elas", numero(t.pessoa_natural!)],
          ["MEI (só contagem)", p.base.mei === null ? "-" : numero(p.base.mei)],
          ["Abertas no mês", numero(t.nova_no_mes!)],
        ]}
      />
      <Tabela
        titulo="Cobertura dos dados"
        colunas={["Dado", "Empresas", "%"]}
        linhas={CONTAGENS.map(([campo, nome]) => [
          nome,
          t[campo] ?? 0,
          <>
            {pct(t[campo] ?? 0, t.total!)}
            <Barra pct={(100 * (t[campo] ?? 0)) / Math.max(1, t.total!)} />
          </>,
        ])}
      />
      <Tabela
        titulo="Por estado"
        colunas={colunas}
        linhas={p.base.por_uf.map((u) => linha(u.uf, u as unknown as Contadores, u.mei))}
        csv={exportar("uf")}
      />
      <Tabela
        titulo="Por setor"
        nota="A Receita não separa MEI por setor nestes totais."
        colunas={colunas}
        linhas={p.base.por_setor.map((x) => linha(x.nome, x as unknown as Contadores, null))}
        csv={exportar("setores")}
      />
      <Tabela
        titulo="Evolução por carga"
        nota="Uma linha por base publicada."
        colunas={["Mês", "À venda", "MEI", "Com site", "Com nota", "Gerada em"]}
        linhas={p.historico.map((h) => [h.mes, h.total ?? 0, h.mei ?? 0, h.site ?? 0, h.nota ?? 0, dataHora(h.gerado_em!)])}
        csv={exportar("cargas")}
      />
    </>
  );
}

type SecaoComControle = Secao & { aoMudar: () => void };

function useControle(aoMudar: () => void) {
  const [ocupado, setOcupado] = useState(false);
  const mudar = (chave: string, valor: boolean, texto: string) => {
    setOcupado(true);
    void api("/api/admin/controle", { chave, valor })
      .then(
        () => {
          avisar(texto);
          aoMudar();
        },
        (e) => avisar(mensagemDe(e)),
      )
      .finally(() => setOcupado(false));
  };
  return { ocupado, mudar };
}

function Robos({ p, exportar, aoMudar }: SecaoComControle) {
  const { ocupado, mudar } = useControle(aoMudar);
  const [uf, setUf] = useState("SP");
  const pedido = Number(p.controles[`reprocessar:${uf}`] ?? 0);
  return (
    <>
      <p className="nota">Os robôs rodam no GitHub Actions e avisam aqui a cada lote. Pausar vale a partir do lote seguinte e não apaga nada.</p>
      <Tabela
        titulo="Andamento"
        vazio="Nenhum robô avisou ainda. Eles começam quando os repositórios do GitHub estiverem criados."
        colunas={["Frente", "Situação", "Fila", "Feitos", "Achados", "Erros", "Por minuto", "Último aviso"]}
        linhas={p.robos.map((r) => [
          `${r.frente}${r.uf ? ` ${r.uf}` : ""}`,
          r.detalhe ? `${ESTADOS[r.estado] ?? r.estado}: ${r.detalhe}` : (ESTADOS[r.estado] ?? r.estado),
          r.fila,
          r.feitos,
          r.achados,
          r.erros,
          r.por_minuto.toLocaleString("pt-BR", { maximumFractionDigits: 1 }),
          dataHora(r.atualizado_em),
        ])}
        csv={exportar("robos")}
      />
      <Execucoes />
      <Tabela
        titulo="Fontes"
        nota="Cada fonte para sozinha ao receber bloqueio ou captcha."
        colunas={["Fonte", "Situação", "Último sucesso", "Bloqueios", ""]}
        linhas={p.fontes.map((f) => [
          FONTES[f.fonte] ?? f.fonte,
          f.ligado ? (f.detalhe ? `${ESTADOS[f.estado] ?? f.estado}: ${f.detalhe}` : (ESTADOS[f.estado] ?? f.estado)) : "Pausada por você",
          f.ultimo_sucesso ? dataHora(f.ultimo_sucesso) : "Nunca",
          f.bloqueios,
          <button
            type="button"
            className="botao botao-claro"
            disabled={ocupado}
            aria-label={`${f.ligado ? "Pausar" : "Ligar"} ${FONTES[f.fonte] ?? f.fonte}`}
            onClick={() => mudar(`fonte:${f.fonte}`, !f.ligado, f.ligado ? "Fonte pausada." : "Fonte ligada.")}
          >
            {f.ligado ? "Pausar" : "Ligar"}
          </button>,
        ])}
        csv={exportar("fontes")}
      />
      <section className="cartao bloco">
        <h2>Reprocessar um estado</h2>
        <p>O pedido entra na próxima execução do robô. A base atual continua no ar até a nova ficar pronta.</p>
        <div className="comparar">
          <label className="grupo">
            Estado
            <select className="campo" value={uf} onChange={(e) => setUf(e.target.value)}>
              {p.ufs.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="botao botao-claro"
            disabled={ocupado || pedido > 0}
            onClick={() => mudar(`reprocessar:${uf}`, true, `Pedido registrado para ${uf}.`)}
          >
            {pedido > 0 ? `Pedido em ${dataHora(pedido)}` : "Pedir"}
          </button>
        </div>
      </section>
    </>
  );
}

function Saude({ p, exportar, aoMudar }: SecaoComControle) {
  const { ia } = p;
  const { ocupado, mudar } = useControle(aoMudar);
  const [resumo, setResumo] = useState("");
  const alertas = p.cotas.filter((c) => c.alerta);
  const cfg = p.cotas_config;
  const corte = p.corte_conta;
  const pctIa = cfg?.efetivo_workers_ai_pct ?? cfg?.workers_ai_pct ?? ia.limite_da_conta_pct ?? null;
  const pctServ = cfg?.efetivo_servicos_pct ?? cfg?.servicos_pct ?? null;
  const pctCorte = cfg?.corte_efetivo_pct ?? cfg?.corte_conta_pct ?? null;
  const corteDisponivel = corte?.disponivel !== false;
  // Sem o número do servidor, a tela não inventa um.
  const dizer = (v: number | null) => (v === null ? "percentual não informado" : `${v}%`);
  return (
    <>
      {alertas.length > 0 && (
        <p className="nota nota-atencao">
          <Icone nome="alerta" />
          Perto do limite de hoje: {alertas.map((c) => RECURSOS[c.recurso] ?? c.recurso).join(", ")}.
        </p>
      )}
      <p className="nota">
        {corteDisponivel
          ? `O Geo Market para sozinho ao chegar no teto de hoje: ${dizer(pctCorte)} da cota grátis da conta (${dizer(pctIa)} na IA; serviços ${dizer(pctServ)}). Os contadores zeram às 21h de Brasília.`
          : `O Geo Market usa o teto próprio (${dizer(pctIa)} na IA; serviços ${dizer(pctServ)}). Corte da conta indisponível: falta um token com leitura de analytics. Os contadores zeram às 21h de Brasília.`}
      </p>
      <Tabela
        titulo="Uso de hoje"
        colunas={["Recurso", "Usado", "Teto", "%"]}
        linhas={p.cotas.map((c) => [
          RECURSOS[c.recurso] ?? c.recurso,
          c.usado,
          c.teto,
          <>
            {c.pct.toLocaleString("pt-BR")}%
            <Barra pct={c.pct} alerta={c.alerta} />
          </>,
        ])}
        csv={exportar("cotas")}
      />
      <section className="cartao bloco">
        <header>
          <h2>Inteligência artificial</h2>
          <button
            type="button"
            className="botao botao-claro"
            disabled={ocupado}
            onClick={() => mudar("ia", !ia.ligada, ia.ligada ? "IA desligada." : "IA ligada.")}
          >
            {ia.ligada ? "Desligar" : "Ligar"}
          </button>
        </header>
        <p>
          {ia.ligada
            ? `Ligada no consultor, até ${dizer(pctIa)} da cota do dia.`
            : "Desligada por você. O consultor responde só com os números da base."}
        </p>
        <p className="apagado">
          {!corteDisponivel
            ? `Corte da conta indisponível. O teto próprio de ${dizer(pctIa)} continua valendo.`
            : ia.trava_da_conta
              ? `A conta inteira usou ${numero(ia.conta_neurons ?? 0)} neurons hoje. A IA do portal desliga se passar de ${dizer(pctCorte)} da cota.`
              : `A trava de ${dizer(pctCorte)} da conta inteira está desligada: falta um token com leitura de analytics. O teto próprio de ${dizer(pctIa)} continua valendo.`}
        </p>
      </section>
      <section className="cartao bloco">
        <header>
          <h2>Resumo do dia</h2>
          <button
            type="button"
            className="botao botao-claro"
            onClick={() =>
              api<{ texto: string }>("/api/admin/resumo").then(
                (r) => setResumo(r.texto),
                (e) => avisar(mensagemDe(e)),
              )
            }
          >
            Gerar
          </button>
        </header>
        {resumo ? (
          <pre className="resumo-dia">{resumo}</pre>
        ) : (
          <p className="apagado">
            {p.email_configurado ? "Chega todo dia no seu e-mail, enviado pelo robô de monitoramento." : "Para receber por e-mail, configure o serviço de envio. Aqui ele pode ser gerado a qualquer hora."}
          </p>
        )}
      </section>
      <Optout p={p} exportar={exportar} aoMudar={aoMudar} />
    </>
  );
}

function Optout({ p, exportar, aoMudar }: SecaoComControle) {
  const [cnpj, setCnpj] = useState("");
  return (
    <>
      <form
        className="cartao bloco"
        onSubmit={(e) => {
          e.preventDefault();
          api("/api/admin/optout", { cnpj }).then(
            () => {
              avisar("Empresa retirada da venda.");
              setCnpj("");
              aoMudar();
            },
            (falha) => avisar(mensagemDe(falha)),
          );
        }}
      >
        <h2>Retirar uma empresa da base</h2>
        <div className="comparar">
          <label className="grupo">
            CNPJ
            <input className="campo" autoComplete="off" placeholder="00.000.000/0001-00" value={cnpj} onChange={(e) => setCnpj(e.target.value)} />
          </label>
          <button className="botao botao-claro" disabled={!cnpj.trim()}>
            Retirar
          </button>
        </div>
      </form>
      <Tabela
        titulo="Pedidos de remoção"
        vazio="Nenhum pedido até agora."
        colunas={["CNPJ", "Quando", "Por onde"]}
        linhas={p.optout.pedidos.map((o) => [o.cnpj, dataHora(o.em), o.canal])}
        csv={exportar("optout")}
      />
    </>
  );
}
