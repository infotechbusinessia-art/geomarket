import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Icone } from "../componentes/Icone";
import { avisar, Carregando, Falha } from "../componentes/ui";
import { api, ErroApi, mensagemDe } from "../lib/api";
import { dataHora, numero, reais } from "../lib/formato";
// Só o formato: nada do servidor entra no pacote do navegador.
import type { Painel } from "../../../api/src/admin/painel";

const RECURSOS: Record<string, string> = {
  ai_neurons: "IA (neurons)",
  workers_requests: "Requisições",
  d1_reads: "Banco: linhas lidas",
  d1_writes: "Banco: linhas gravadas",
  kv_reads: "KV: leituras",
  kv_writes: "KV: gravações",
  r2_ops: "R2: operações",
};
const CAMPOS: Record<string, string> = {
  coordenada: "Localização no mapa",
  bairro: "Bairro",
  telefone_informado: "Telefone informado",
  email_informado: "E-mail informado",
  telefone_valido: "Telefone validado",
  telefone_fixo: "Telefone fixo",
  telefone_celular: "Celular",
  email_mx: "E-mail com domínio ativo",
  email_corporativo: "E-mail corporativo",
  contador_marcado: "Contato de contador marcado",
  site_ativo: "Site ativo",
  tecnologia: "Tecnologia do site",
  score: "Nota do lead",
  pgfn: "Dívida ativa (PGFN)",
  ceis_cnep: "Sanções (CEIS/CNEP)",
  vertical: "Dados do setor",
  reputacao_consumidor_gov: "Reputação: consumidor.gov",
  reputacao_instagram: "Reputação: Instagram",
  reputacao_maps: "Reputação: Google Maps",
  reputacao_reclame_aqui: "Reputação: Reclame Aqui",
  reputacao_site: "Reputação: site próprio",
};
const SITUACOES: Record<string, string> = {
  ok: "Disponível",
  sem_validacao: "Sem validação",
  nao_implementado: "Não implementado",
};
const FONTES: Record<string, string> = {
  consumidor_gov: "consumidor.gov",
  instagram_graph: "Instagram (API)",
  site_proprio: "Site da empresa",
  google_maps_scrape: "Google Maps",
  reclame_aqui_scrape: "Reclame Aqui",
  instagram_scrape: "Instagram (coleta)",
};
const ABAS = [
  ["negocio", "Negócio"],
  ["base", "Base"],
  ["cobertura", "Cobertura"],
  ["saude", "Saúde"],
] as const;
type Aba = (typeof ABAS)[number][0];

export function Admin() {
  const [filtros, setFiltros] = useState({ dias: "30", setor: "", uf: "" });
  const [aba, setAba] = useState<Aba>("negocio");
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
        if (e instanceof ErroApi && e.status === 401) setEntrada(true);
        else setErro(mensagemDe(e));
      },
    );
  }, [filtros]);
  useEffect(carregar, [carregar]);

  if (entrada) return <Entrada aoEntrar={carregar} />;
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
      {erro && <Falha mensagem={erro} aoTentar={carregar} />}

      <div className="alternar admin-abas" role="group" aria-label="Seções do painel">
        {ABAS.map(([id, nome]) => (
          <button key={id} type="button" aria-pressed={aba === id} onClick={() => setAba(id)}>
            {nome}
          </button>
        ))}
      </div>

      {aba === "negocio" && <Negocio p={painel} exportar={exportar} />}
      {aba === "base" && <Base p={painel} exportar={exportar} />}
      {aba === "cobertura" && <Cobertura p={painel} exportar={exportar} />}
      {aba === "saude" && <Saude p={painel} exportar={exportar} />}
    </div>
  );
}

function Entrada({ aoEntrar }: { aoEntrar: () => void }) {
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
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
          <input className="campo" name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Código de acesso
          <input className="campo" name="codigo" autoComplete="one-time-code" autoCapitalize="characters" required />
        </label>
        {erro && <Falha mensagem={erro} />}
        <button className="botao botao-grande" disabled={enviando}>
          {enviando ? "Entrando…" : "Entrar"}
        </button>
        <p className="apagado">
          O código aparece no terminal ao fazer o deploy e vale um login. A sessão dura 7 dias neste
          navegador.
        </p>
      </form>
    </div>
  );
}

type Secao = { p: Painel; exportar: (tabela: string) => string };

function Numeros({ itens }: { itens: Array<[string, ReactNode]> }) {
  return (
    <dl className="numeros">
      {itens.map(([nome, valor]) => (
        <div key={nome}>
          <dt>{nome}</dt>
          <dd>{valor}</dd>
        </div>
      ))}
    </dl>
  );
}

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

function Barra({ pct, alerta = false }: { pct: number; alerta?: boolean }) {
  return (
    <span className={`barra${alerta ? " barra-alerta" : ""}`}>
      <i style={{ width: `${Math.min(100, pct)}%` }} />
    </span>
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
          ["Visitantes com conta", numero(n.contas)],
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
  const t = p.base.total;
  const colunas = ["", "Empresas", "EI", "MEI"];
  return (
    <>
      {p.carga && (
        <p className="nota">
          Carga {p.carga.versao}, competência {p.carga.competencia}, gerada em{" "}
          {dataHora(Date.parse(p.carga.gerado_em) / 1000)}. Fonte: {p.carga.fonte}.
        </p>
      )}
      <Numeros
        itens={[
          ["Estabelecimentos ativos", numero(t.pj + t.ei + t.mei)],
          ["À venda", numero(t.pj + t.ei)],
          ["Empresas", numero(t.pj)],
          ["Empresários individuais (sem contato)", numero(t.ei)],
          ["MEI (só contagem)", numero(t.mei)],
        ]}
      />
      <Tabela
        titulo="Por UF"
        colunas={colunas}
        linhas={p.base.por_uf.map((u) => [u.uf, u.pj, u.ei, u.mei])}
        csv={exportar("uf")}
      />
      <Tabela
        titulo="Por setor"
        colunas={colunas}
        linhas={p.base.por_setor.map((s) => [s.nome, s.pj, s.ei, s.mei])}
        csv={exportar("setores")}
      />
      <Tabela
        titulo="Por município"
        colunas={colunas}
        linhas={p.base.por_cidade.map((c) => [c.nome, c.pj, c.ei, c.mei])}
        csv={exportar("cidades")}
      />
    </>
  );
}

function Cobertura({ p, exportar }: Secao) {
  if (!p.cobertura) return <p className="nota nota-atencao">Nenhuma carga aplicada no banco.</p>;
  return (
    <>
      <p className="nota">
        Percentual sobre as {numero(p.cobertura.total)} fichas da carga inteira, sem os filtros acima.
        Telefone e e-mail são os informados à Receita: nenhum foi validado.
      </p>
      <Numeros
        itens={p.cobertura.niveis.map((n) => [
          `Ficha ${n.nivel}`,
          `${numero(n.qtd)} (${n.pct.toLocaleString("pt-BR")}%)`,
        ])}
      />
      <Tabela
        titulo="Campos"
        colunas={["Campo", "Cobertura", "Situação"]}
        linhas={p.cobertura.campos.map((c) => [
          CAMPOS[c.campo] ?? c.campo,
          <>
            {c.pct.toLocaleString("pt-BR")}%
            <Barra pct={c.pct} />
          </>,
          SITUACOES[c.status] ?? c.status,
        ])}
        csv={exportar("cobertura")}
      />
      <Tabela
        titulo="Cargas"
        colunas={["Versão", "Data", "À venda", "MEI", "Tempo"]}
        linhas={p.cargas.map((c) => [
          c.versao,
          dataHora(Date.parse(c.em) / 1000),
          c.linhas_vendaveis,
          c.mei_agregados,
          `${c.tempo_s.toLocaleString("pt-BR")} s`,
        ])}
        csv={exportar("cargas")}
      />
      {p.fila && (
        <p className="nota">
          Fila de enriquecimento: {numero(p.fila.pendentes)} pendentes, {numero(p.fila.processados)}{" "}
          processados, {numero(p.fila.erro)} com erro. {p.fila.nota}
        </p>
      )}
    </>
  );
}

function Saude({ p, exportar }: Secao) {
  const { workflow, ia_conta: ia } = p.saude;
  return (
    <>
      <p className="nota">
        O Geo Market para sozinho ao chegar no teto de hoje: 20% da cota grátis da conta (15% na IA). Os
        contadores zeram às 21h de Brasília.
      </p>
      <Tabela
        titulo="Uso de hoje"
        colunas={["Recurso", "Usado", "Teto", "%"]}
        linhas={p.saude.cotas.map((c) => [
          RECURSOS[c.recurso] ?? c.recurso,
          c.usado,
          c.teto,
          <>
            {c.pct.toLocaleString("pt-BR")}%
            <Barra pct={c.pct} alerta={c.pct >= 80} />
          </>,
        ])}
        csv={exportar("cotas")}
      />
      <section className="cartao bloco">
        <h2>IA na conta inteira</h2>
        <p>
          {ia.trava_ativa
            ? `A conta usou ${numero(ia.neurons ?? 0)} neurons hoje. A IA do portal desliga se ela passar de ${ia.limite_pct}% da cota.`
            : `A trava de ${ia.limite_pct}% da conta inteira está desligada: falta um token com permissão de leitura de analytics. O teto próprio de 15% continua valendo.`}
        </p>
      </section>
      <section className="cartao bloco">
        <h2>Atualização mensal da base</h2>
        <p>
          {workflow?.status === "nunca_executado"
            ? "A rotina automática ainda não rodou nenhuma vez."
            : `Situação: ${workflow?.status ?? "sem informação"}.`}{" "}
          {workflow?.nota}
        </p>
      </section>
      <Tabela
        titulo="Fontes de reputação"
        colunas={["Fonte", "Situação", "Último sucesso", "Bloqueios"]}
        linhas={p.saude.fontes.map((f) => [
          FONTES[f.fonte] ?? f.fonte,
          f.ligado ? "Ligada" : "Desligada",
          f.ultimo_sucesso ?? "Nunca rodou",
          f.bloqueios_429,
        ])}
        csv={exportar("fontes")}
      />
    </>
  );
}
