import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

type Dash = {
  gerado_em_painel?: string;
  fonte_carga?: string;
  carga?: { versao?: string; receita_competencia?: string; fonte?: string; uf_filtro?: string };
  base?: {
    ativos_processados?: number;
    vendaveis?: number;
    mei_excluidos?: number;
    pj?: number;
    empresario_individual?: number;
    por_uf?: Record<string, number>;
    por_cnae2?: Record<string, number>;
    por_municipio_top?: Record<string, number>;
    food_service_cnae56?: { vendaveis?: number; mei?: number; ativos?: number };
  };
  cobertura?: {
    leads_vitrine?: number;
    pessoa_natural?: number;
    niveis?: Record<string, { count: number; pct: number }>;
    campos?: Record<string, { count: number; pct: number; status?: string; precisao?: string }>;
  };
  evolucao?: {
    coberturas_diarias?: Array<Record<string, number | string>>;
    fila?: Array<Record<string, unknown>>;
    cargas?: Array<Record<string, unknown>>;
  };
  saude?: {
    workflow_mensal?: { status?: string; ultima_execucao?: string };
    fontes?: Record<string, Record<string, unknown>>;
    workers_ai?: Record<string, unknown>;
    cotas_free?: Record<string, { usado: number; cap: number; frac: number; pct_cap: number }>;
    travas?: Record<string, unknown>;
  };
  negocio?: Record<string, unknown>;
  portas?: Record<string, string>;
  seo_paginas?: number;
};

function Bar({ pct, label }: { pct: number; label: string }) {
  const w = Math.max(0, Math.min(100, pct));
  return (
    <div className="admin-bar" title={`${label}: ${pct}%`}>
      <div className="admin-bar-fill" style={{ width: `${w}%` }} />
      <span>{label}</span>
      <strong>{pct.toFixed(1)}%</strong>
    </div>
  );
}

function Spark({ values }: { values: number[] }) {
  if (!values.length) return <svg className="admin-spark" viewBox="0 0 100 28" />;
  const max = Math.max(...values, 1);
  const pts = values
    .map((v, i) => {
      const x = values.length === 1 ? 50 : (i / (values.length - 1)) * 100;
      const y = 26 - (v / max) * 24;
      return `${x},${y}`;
    })
    .join(" ");
  return (
    <svg className="admin-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden>
      <polyline fill="none" stroke="currentColor" strokeWidth="2" points={pts} />
    </svg>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="admin-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {hint ? <em>{hint}</em> : null}
    </div>
  );
}

export function AdminPage() {
  const [email, setEmail] = useState("dono@infotechbi.local");
  const [codigo, setCodigo] = useState("");
  const [codigoDev, setCodigoDev] = useState<string | null>(null);
  const [authed, setAuthed] = useState(false);
  const [me, setMe] = useState<string | null>(null);
  const [dash, setDash] = useState<Dash | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [uf, setUf] = useState("SP");
  const [cnae, setCnae] = useState("56");
  const [periodo, setPeriodo] = useState("carga");

  const loadDash = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ uf, cnae, periodo });
      const res = await fetch(`/api/admin/dashboard?${q}`, { credentials: "include" });
      if (res.status === 401) {
        setAuthed(false);
        setDash(null);
        setError("Sessão admin necessária");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as Dash;
      setDash(body);
      setAuthed(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [uf, cnae, periodo]);

  useEffect(() => {
    fetch("/api/admin/me", { credentials: "include" })
      .then(async (r) => {
        if (r.ok) {
          const j = await r.json();
          setMe(j.email);
          setAuthed(true);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (authed) void loadDash();
  }, [authed, loadDash]);

  async function pedirCodigo(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch("/api/admin/auth/request-code", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email }),
    });
    const body = await res.json();
    if (!res.ok) {
      setError(body.error || "Falha");
      return;
    }
    setCodigoDev(body.codigoDev ?? null);
    if (body.codigoDev) setCodigo(body.codigoDev);
  }

  async function verificar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch("/api/admin/auth/verify", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ email, codigo }),
    });
    const body = await res.json();
    if (!res.ok) {
      setError(body.error || "Falha");
      return;
    }
    setMe(body.email);
    setAuthed(true);
  }

  async function logout() {
    await fetch("/api/admin/auth/logout", {
      method: "POST",
      credentials: "include",
      headers: { "sec-fetch-site": "same-origin" },
    });
    setAuthed(false);
    setDash(null);
    setMe(null);
  }

  const sparkCobertura = useMemo(() => {
    const series = dash?.evolucao?.coberturas_diarias ?? [];
    return series.map((p) => Number(p.coordenada_pct ?? 0));
  }, [dash]);

  if (!authed) {
    return (
      <main className="admin-page">
        <header className="admin-hero">
          <p className="eyebrow">Info Tech BI Geo Market</p>
          <h1>Área admin</h1>
          <p>Acesso exclusivo do dono — login por código, como no portal.</p>
        </header>
        <form className="admin-login" onSubmit={pedirCodigo}>
          <label>
            E-mail admin
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
          </label>
          <button type="submit">Enviar código</button>
        </form>
        <form className="admin-login" onSubmit={verificar}>
          <label>
            Código
            <input value={codigo} onChange={(e) => setCodigo(e.target.value)} inputMode="numeric" required />
          </label>
          <button type="submit">Entrar</button>
        </form>
        {codigoDev ? <p className="admin-hint">Dev: código {codigoDev}</p> : null}
        <p className="admin-hint">
          Em deploy de teste sem e-mail: use o código bootstrap impresso uma vez por{" "}
          <code>deploy.sh apply</code> (secret ADMIN_BOOTSTRAP_CODE).
        </p>
        {error ? <p className="admin-error">{error}</p> : null}
      </main>
    );
  }

  const base = dash?.base;
  const cob = dash?.cobertura;
  const ai = dash?.saude?.workers_ai;
  const cotas = dash?.saude?.cotas_free;
  const travas = dash?.saude?.travas;

  return (
    <main className="admin-page">
      <header className="admin-hero">
        <div className="admin-hero-row">
          <div>
            <p className="eyebrow">Info Tech BI Geo Market · admin</p>
            <h1>Operação e cobertura</h1>
            <p>
              {me} · carga {dash?.carga?.versao ?? "—"} · {dash?.fonte_carga}
              {loading ? " · atualizando…" : ""}
            </p>
          </div>
          <button type="button" className="ghost" onClick={() => void logout()}>
            Sair
          </button>
        </div>
        <div className="admin-filters">
          <label>
            UF
            <select value={uf} onChange={(e) => setUf(e.target.value)}>
              <option value="SP">SP</option>
              <option value="">Todas (carga)</option>
            </select>
          </label>
          <label>
            CNAE
            <select value={cnae} onChange={(e) => setCnae(e.target.value)}>
              <option value="56">56 food service</option>
              <option value="">Todos</option>
            </select>
          </label>
          <label>
            Período
            <select value={periodo} onChange={(e) => setPeriodo(e.target.value)}>
              <option value="carga">Carga atual</option>
              <option value="mes">Mensal</option>
            </select>
          </label>
          <button type="button" onClick={() => void loadDash()}>
            Atualizar
          </button>
          <a className="admin-csv" href="/api/admin/export.csv?table=cobertura">
            CSV cobertura
          </a>
          <a className="admin-csv" href="/api/admin/export.csv?table=cotas">
            CSV cotas
          </a>
        </div>
      </header>

      {error ? <p className="admin-error">{error}</p> : null}

      <section className="admin-section">
        <h2>1. Base</h2>
        <div className="admin-grid">
          <Stat label="Ativos processados" value={base?.ativos_processados ?? "—"} />
          <Stat label="Vendáveis (PJ+EI)" value={base?.vendaveis ?? "—"} />
          <Stat label="PJ" value={base?.pj ?? "—"} />
          <Stat label="EI" value={base?.empresario_individual ?? "—"} />
          <Stat label="MEI excluídos" value={base?.mei_excluidos ?? "—"} hint="só contagem" />
          <Stat
            label="Food service CNAE56"
            value={base?.food_service_cnae56?.vendaveis ?? "—"}
            hint={`MEI ${base?.food_service_cnae56?.mei ?? 0}`}
          />
          <Stat label="Carga Receita" value={dash?.carga?.receita_competencia ?? "—"} />
          <Stat label="Versão" value={dash?.carga?.versao ?? "—"} />
        </div>
        <div className="admin-split">
          <div>
            <h3>Por UF</h3>
            {Object.entries(base?.por_uf ?? {}).map(([k, v]) => (
              <Bar key={k} label={k} pct={base?.ativos_processados ? (100 * v) / base.ativos_processados : 0} />
            ))}
          </div>
          <div>
            <h3>Top CNAE2</h3>
            {Object.entries(base?.por_cnae2 ?? {})
              .slice(0, 8)
              .map(([k, v]) => (
                <Bar key={k} label={k} pct={base?.ativos_processados ? (100 * v) / base.ativos_processados : 0} />
              ))}
          </div>
        </div>
        <p className="admin-hint">
          Portas: MEI zero = {dash?.portas?.mei_zero ?? "—"} · Pessoa natural = {dash?.portas?.pessoa_natural ?? "—"} ·
          SEO páginas = {dash?.seo_paginas ?? 0}
        </p>
      </section>

      <section className="admin-section">
        <h2>2. Cobertura do enriquecimento</h2>
        <div className="admin-grid">
          <Stat label="Leads vitrine" value={cob?.leads_vitrine ?? "—"} />
          <Stat label="PN (agregado)" value={cob?.pessoa_natural ?? "—"} hint="sem PII" />
          <Stat label="Essencial" value={`${cob?.niveis?.essencial?.count ?? 0} (${cob?.niveis?.essencial?.pct ?? 0}%)`} />
          <Stat label="Completo" value={`${cob?.niveis?.completo?.count ?? 0} (${cob?.niveis?.completo?.pct ?? 0}%)`} />
          <Stat label="Vertical" value={`${cob?.niveis?.vertical?.count ?? 0} (${cob?.niveis?.vertical?.pct ?? 0}%)`} />
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Campo</th>
                <th>N</th>
                <th>%</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(cob?.campos ?? {}).map(([campo, v]) => (
                <tr key={campo}>
                  <td>
                    {campo}
                    {v.precisao ? <small> · {v.precisao}</small> : null}
                  </td>
                  <td>{v.count}</td>
                  <td>
                    <Bar label="" pct={v.pct} />
                  </td>
                  <td>{v.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section">
        <h2>3. Evolução</h2>
        <div className="admin-split">
          <div>
            <h3>Cobertura coordenada (%)</h3>
            <Spark values={sparkCobertura} />
            <ul className="admin-list">
              {(dash?.evolucao?.coberturas_diarias ?? []).map((p, i) => (
                <li key={i}>
                  {String(p.dia)} · coord {String(p.coordenada_pct)}% · essencial {String(p.essencial_pct)}%
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3>Fila enriquecimento</h3>
            <ul className="admin-list">
              {(dash?.evolucao?.fila ?? []).map((f, i) => (
                <li key={i}>
                  pendentes {String(f.pendentes)} · processados {String(f.processados)} · erro {String(f.erro)} · idade{" "}
                  {String(f.idade_media_dias ?? "—")}
                </li>
              ))}
            </ul>
            <h3>Cargas</h3>
            <ul className="admin-list">
              {(dash?.evolucao?.cargas ?? []).map((c, i) => (
                <li key={i}>
                  {String(c.versao)} · {String(c.tempo_s)}s · linhas {String(c.linhas_vendaveis)} · MEI{" "}
                  {String(c.mei_agregados)}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="admin-section">
        <h2>4. Saúde e cotas (conta compartilhada)</h2>
        <div className="admin-grid">
          <Stat label="Workflow mensal" value={String(dash?.saude?.workflow_mensal?.status ?? "—")} />
          <Stat
            label="AI Geo Market"
            value={`${ai?.neurons_usados_hoje_geomarket ?? 0} / ${ai?.teto_geomarket ?? "—"}`}
            hint={`${Math.round(Number(ai?.fracao_geomarket ?? 0.15) * 100)}% da cota`}
          />
          <Stat
            label="AI conta (hoje)"
            value={ai?.account_neurons_hoje == null ? "indisponível" : String(ai.account_neurons_hoje)}
            hint={
              ai?.corte_fail_closed
                ? "fail-closed"
                : `soft ${Math.round(Number(travas?.ai_account_soft_pct ?? 70))}%`
            }
          />
          <Stat label="Prefixo recursos" value={String(travas?.prefixo ?? "geomarket-")} />
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Cota Free (máx 20% Geo Market)</th>
                <th>Usado</th>
                <th>Cap</th>
                <th>% cap</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(cotas ?? {}).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v.usado}</td>
                  <td>{v.cap}</td>
                  <td>
                    <Bar label="" pct={v.pct_cap} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Fontes / crawlers</h3>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Fonte</th>
                <th>Ligado</th>
                <th>Último sucesso</th>
                <th>429</th>
                <th>Limite dia</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(dash?.saude?.fontes ?? {}).map(([nome, f]) => (
                <tr key={nome}>
                  <td>{nome}</td>
                  <td>{f.ligado ? "sim" : "não"}</td>
                  <td>{String(f.ultimo_sucesso ?? "—")}</td>
                  <td>{String(f.bloqueios_429 ?? 0)}</td>
                  <td>
                    {String(f.usado_hoje ?? 0)}/{String(f.limite_diario ?? "—")}
                    {f.motivo_off ? <small> · {String(f.motivo_off)}</small> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-section">
        <h2>5. Negócio</h2>
        <div className="admin-grid">
          <Stat label="Usuários" value={String(dash?.negocio?.usuarios ?? 0)} />
          <Stat label="Pix aprovados (sim)" value={String(dash?.negocio?.pix_aprovados ?? 0)} />
          <Stat label="Leads entregues" value={String(dash?.negocio?.leads_entregues ?? 0)} />
          <Stat
            label="IA perguntas hoje"
            value={`${dash?.negocio?.ia_perguntas_hoje ?? 0}/${dash?.negocio?.ia_limite_dia ?? 5}`}
          />
        </div>
        <div className="admin-split">
          <div>
            <h3>Buscas mais feitas</h3>
            <ul className="admin-list">
              {((dash?.negocio?.buscas_mais_feitas as Array<{ query: string; total: number }>) ?? []).length === 0 ? (
                <li>Nenhuma ainda</li>
              ) : (
                ((dash?.negocio?.buscas_mais_feitas as Array<{ query: string; total: number }>) ?? []).map((b) => (
                  <li key={b.query}>
                    {b.query} · {b.total}
                  </li>
                ))
              )}
            </ul>
          </div>
          <div>
            <h3>Buscas sem resultado</h3>
            <ul className="admin-list">
              {((dash?.negocio?.buscas_sem_resultado as Array<{ query: string; total: number }>) ?? []).length === 0 ? (
                <li>Nenhuma ainda</li>
              ) : (
                ((dash?.negocio?.buscas_sem_resultado as Array<{ query: string; total: number }>) ?? []).map((b) => (
                  <li key={b.query}>
                    {b.query} · {b.total}
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
