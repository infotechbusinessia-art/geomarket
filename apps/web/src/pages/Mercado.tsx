import { estimateConsumo } from "@infotech/mercado";
import { useEffect, useMemo, useState } from "react";
import { fetchMercadoLocal, type MercadoFile } from "../lib/api";
import { formatCompact, formatReais } from "../lib/format";

const LAT_MIN = -23.65;
const LAT_MAX = -23.45;
const LON_MIN = -46.75;
const LON_MAX = -46.58;

function toMapPos(lat: number, lon: number) {
  const top = ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * 100;
  const left = ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * 100;
  return {
    top: `${Math.min(96, Math.max(4, top))}%`,
    left: `${Math.min(96, Math.max(4, left))}%`,
  };
}

export function MercadoPage() {
  const [data, setData] = useState<MercadoFile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchMercadoLocal()
      .then(setData)
      .catch((e) => setError((e as Error).message));
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    return data.bairros.map((b) => {
      const est = estimateConsumo({
        populacao: b.populacao,
        rendaMedia: b.rendaMedia,
        coefKgPerCapita: b.coefKgPerCapita,
        coefReaisPerCapita: b.coefReaisPerCapita,
      });
      const vendidos = b.estabelecimentos - b.mei;
      return { ...b, est, vendidos };
    });
  }, [data]);

  // Totais sempre derivados das linhas — evita divergência topo × tabela
  const totais = useMemo(() => {
    const estabelecimentos = rows.reduce((a, r) => a + r.estabelecimentos, 0);
    const mei = rows.reduce((a, r) => a + r.mei, 0);
    return { estabelecimentos, mei, vendaveis: estabelecimentos - mei };
  }, [rows]);

  return (
    <div className="page">
      <h1 style={{ fontFamily: "var(--font-display)", marginTop: 0 }}>Mapa de mercado</h1>
      <p className="muted">Estimativas com @infotech/mercado · carga {data?.version ?? "…"}</p>
      {error ? <div className="error-banner">{error}</div> : null}

      {data ? (
        <p style={{ fontSize: "1.05rem" }}>
          <strong>Estabelecimentos na área:</strong> {totais.estabelecimentos} ({totais.mei} MEI, não
          vendidos nesta fase · {totais.vendaveis} vendáveis)
        </p>
      ) : null}

      <div className="grid-2">
        <div className="panel">
          <h2>Potencial por bairro</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Bairro</th>
                <th>Pop.</th>
                <th>Consumo R$/ano</th>
                <th>Faixa</th>
                <th>Estab.</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.nome}>
                  <td>{r.nome}</td>
                  <td>{formatCompact(r.populacao)}</td>
                  <td>{formatReais(r.est.reaisAno)}</td>
                  <td className="muted">
                    {formatReais(r.est.faixaBaixa)} – {formatReais(r.est.faixaAlta)}
                  </td>
                  <td>
                    {r.vendidos} vendáveis · {r.mei} MEI
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          <h2>Mapa (amostra)</h2>
          <div className="map-placeholder" aria-label="Mapa de bairros">
            {rows.map((r) => {
              if (r.lat == null || r.lon == null) return null;
              const pos = toMapPos(r.lat, r.lon);
              const size = 10 + Math.min(18, r.estabelecimentos * 6);
              return (
                <span
                  key={r.nome}
                  className="map-dot"
                  style={{
                    top: pos.top,
                    left: pos.left,
                    width: size,
                    height: size,
                    background: r.mei > 0 ? "var(--coral)" : "var(--verde-agua)",
                    opacity: 0.85,
                  }}
                  title={`${r.nome}: ${r.vendidos} vendáveis, ${r.mei} MEI`}
                />
              );
            })}
          </div>
          <p className="muted" style={{ marginTop: "0.75rem", fontSize: "0.85rem" }}>
            Verde = só vendáveis · coral = bairro com MEI na contagem agregada (não listado como lead).
          </p>
        </div>
      </div>
    </div>
  );
}
