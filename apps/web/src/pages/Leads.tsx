import { LEVEL_CREDITS, PESSOA_NATURAL_CREDITS, priceInReais } from "@infotech/core";
import { useEffect, useMemo, useState } from "react";
import {
  comprarLeads,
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

function creditsForLead(lead: LeadRow): number {
  return lead.pessoa_natural ? PESSOA_NATURAL_CREDITS : LEVEL_CREDITS.essencial;
}

export function LeadsPage() {
  const [data, setData] = useState<LeadsFile | null>(null);
  const [cubo, setCubo] = useState<Record<string, unknown> | null>(null);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);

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

  const selectedLeads = useMemo(() => {
    const leads = data?.leads ?? [];
    return [...selected]
      .map((id) => leads.find((l) => l.id === id))
      .filter((l): l is LeadRow => Boolean(l));
  }, [selected, data]);

  const credits = useMemo(
    () => selectedLeads.reduce((sum, lead) => sum + creditsForLead(lead), 0),
    [selectedLeads],
  );

  const price = priceInReais(credits, "inicial");

  function toggle(lead: LeadRow) {
    setReceipt(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(lead.id)) next.delete(lead.id);
      else next.add(lead.id);
      return next;
    });
  }

  async function checkout() {
    if (!selectedLeads.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await comprarLeads(
        selectedLeads.map((l) => ({
          lead_id: l.id,
          nivel: "essencial" as const,
          pessoa_natural: l.pessoa_natural,
        })),
        crypto.randomUUID(),
      );
      setReceipt(
        `Compra ${result.compraId.slice(0, 8)} · ${result.creditos} cr debitados · saldo ${result.saldo}`,
      );
      setSelected(new Set());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <h1 style={{ fontFamily: "var(--font-display)", marginTop: 0 }}>Leads food service — SP</h1>
      {error ? <div className="error-banner">{error}</div> : null}
      {receipt ? <div className="ok-banner">{receipt}</div> : null}
      {cubo ? (
        <p className="muted">
          Cubo público {String(cubo.uf)} · {String(cubo.total)} registros agregados ·{" "}
          {String(cubo.pessoa_natural ?? "—")} pessoa natural (EI). MEI não entra nesta lista.
        </p>
      ) : (
        <p className="muted">
          Amostra local · {data?.total ?? "…"} leads vendáveis (sem MEI). Selos EI = empresário
          individual sem contato.
        </p>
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
            {filtered.map((lead) => {
              const on = selected.has(lead.id);
              return (
                <li key={lead.id}>
                  <button
                    type="button"
                    className={`lead-item ${on ? "selected" : ""}`}
                    style={{ width: "100%", textAlign: "left", color: "inherit" }}
                    onClick={() => toggle(lead)}
                    aria-pressed={on}
                  >
                    <div className="lead-item-main">
                      <span className={`check ${on ? "on" : ""}`} aria-hidden>
                        {on ? "✓" : ""}
                      </span>
                      <div>
                        <div className="name">{lead.nome}</div>
                        <LeadMeta lead={lead} />
                      </div>
                    </div>
                    <span className="badge">{lead.score.toFixed(2)}</span>
                  </button>
                </li>
              );
            })}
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
                  style={{
                    top: pos.top,
                    left: pos.left,
                    opacity: selected.has(lead.id) ? 1 : 0.55,
                    outline: selected.has(lead.id) ? "2px solid var(--ambar)" : "none",
                  }}
                  title={`${lead.nome} · ${lead.bairro}`}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="cart-footer">
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>Nível Essencial</strong>
          <p className="muted" style={{ margin: "0.25rem 0 0" }}>
            {selected.size} lead(s) · {formatCredits(credits)} crédito(s)
            {selectedLeads.length ? (
              <>
                {" "}
                · {selectedLeads.map((l) => l.nome).join(", ")}
              </>
            ) : null}
          </p>
        </div>
        <span style={{ fontFamily: "var(--font-display)", fontSize: "1.35rem", color: "var(--ambar)" }}>
          {formatReais(price)}
        </span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!selected.size || busy}
          onClick={() => void checkout()}
        >
          {busy ? "Comprando…" : "Baixar CSV (debitar)"}
        </button>
      </div>
    </div>
  );
}

function LeadMeta({ lead }: { lead: LeadRow }) {
  return (
    <p className="muted" style={{ margin: "0.15rem 0 0" }}>
      {lead.cnpj} · {lead.bairro} · CNAE {lead.cnae}{" "}
      {lead.pessoa_natural ? (
        <span className="badge pn" title="Empresário individual — sem contato">
          EI · sem contato
        </span>
      ) : null}
    </p>
  );
}
