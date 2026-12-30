import { estimateConsumo } from "@infotech/mercado";
import { useEffect, useMemo, useState } from "react";
import { fetchMercadoLocal, type MercadoFile } from "../lib/api";
import { formatCompact, formatReais } from "../lib/format";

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

  return (
    <div className="page">
      <h1 style={{ fontFamily: "var(--font-display)", marginTop: 0 }}>Mapa de mercado</h1>
      <p className="muted">Estimativas com @infotech/mercado · carga {data?.version ?? "…"}</p>
      {error ? <div className="error-banner">{error}</div> : null}

      {data ? (
        <p style={{ fontSize: "1.05rem" }}>
          <strong>Estabelecimentos:</strong> {data.estabelecimentos_total} ({data.mei_total} MEI, não
          vendidos)
        </p>
      ) : null}

      <div className="panel">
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
    </div>
  );
}