import { LEVEL_CREDITS, priceInReais } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import {
  fetchCuboResumo,
  fetchLeadsLocal,
  type LeadRow,
  type LeadsFile,
} from "../lib/api";
import { formatCredits, formatReais } from "../lib/format";

const LAT_MIN = -23.78;
const LAT_MAX = -23.48;
const LON_MIN = -46.88;
const LON_MAX = -46.52;

function toMapPos(lat: number, lon: number) {
  const top = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * 100;
  const left = ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * 100;
  return {
    top: `${Math.min(96, Math.max(4, top))}%`,
    left: `${Math.min(96, Math.max(4, left))}%`,
  };
}

export function LeadsPage() {
  const [data, setData] = useState<LeadsFile | null>(null);
  const [cubo, setCubo] = useState<Record<string, unknown> | null>(null);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [leads, resumo] = await Promise.all([fetchLeadsLocal(), fetchCuboResumo()]);
        if (!cancelled) {
          setData(leads);
          setCubo(resumo);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const list = data?.leads ?? [];
    const term = q.trim().toLowerCase();
    if (!term) return list;
    return list.filter(
      (l) =>
        l.nome.toLowerCase().includes(term) ||
        l.bairro.toLowerCase().includes(term) ||
        l.cnpj.includes(term) ||
        l.cnae.includes(term),
    );
  }, [data, q]);

  const credits = useMemo(() => {
    let total = 0;
    const leads = data?.leads ?? [];
    for (const id of selected) {
      const lead = leads.find((l) => l.id === id);
      if (lead) {
        let c = LEVEL_CREDITS.essencial;
        if (lead.pessoa_natural) c += 1;
        total += c;
      }
    }
    return total;
  }, [selected, data]);

  const price = priceInReais(credits, "inicial");

  function toggle(lead: LeadRow) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(lead.id)) next.delete(lead.id);
      else next.add(lead.id);
      return next;
    });
  }

  return (
    <div className="page">
      <h1 style={{ fontFamily: "var(--font-display)", marginTop: 0 }}>Leads food service — SP</h1>
      {error ? <div className="error-banner">{error}</div> : null}
      {cubo ? (
        <p className="muted">
          Cubo público {String(cubo.uf)} · {String(cubo.total)} registros agregados ·{" "}
          {String(cubo.pessoa_natural ?? "—")} pessoa natural
        </p>
      ) : (
        <p className="muted">Cubo gzip indisponível no build estático — usando amostra local.</p>
      )}

      <input
        className="search-input"
        placeholder="Buscar por nome, bairro, CNAE ou CNPJ mascarado…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />

      <div className="grid-2">
        <div className="panel">
          <h2>Lista ({filtered.length})</h2>
          <ul className="lead-list">
            {filtered.map((lead) => (
              <li key={lead.id}>
                <button
                  type="button"
                  className={`lead-item ${selected.has(lead.id) ? "selected" : ""}`}
                  style={{ width: "100%", textAlign: "left", color: "inherit" }}
                  onClick={() => toggle(lead)}
                >
                  <div>
                    <div className="name">{lead.nome}</div>
                    <LeadMeta lead={lead} />
                  </div>
                  <span className="badge">{lead.score.toFixed(2)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="panel">
          <h2>Mapa (amostra)</h2>
          <div className="map-placeholder" aria-label="Mapa esquemático">
            {filtered.map((lead) => {
              const pos = toMapPos(lead.lat, lead.lon);
              return (
                <span
                  key={lead.id}
                  className="map-dot"
                  style={{ top: pos.top, left: pos.left, opacity: selected.has(lead.id) ? 1 : 0.65 }}
                  title={`${lead.nome} · ${lead.bairro}`}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="cart-footer">
        <div>
          <strong>Nível Essencial</strong>
          <p className="muted" style={{ margin: "0.25rem 0 0" }}>
            {selected.size} lead(s) · {formatCredits(credits)} crédito(s)
          </p>
        </div>
        <span style={{ fontFamily: "var(--font-display)", fontSize: "1.35rem", color: "var(--ambar)" }}>
          {formatReais(price)}
        </span>
      </div>
    </div>
  );
}

function LeadMeta({ lead }: { lead: LeadRow }) {
  return (
    <p className="muted" style={{ margin: "0.15rem 0 0" }}>
      {lead.cnpj} · {lead.bairro} · CNAE {lead.cnae}{" "}
      {lead.pessoa_natural ? <span className="badge pn">EI</span> : null}
    </p>
  );
}