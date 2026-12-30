import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { PacoteId } from "@infotech/core";
import {
  criarPagamentoPix,
  fetchCarteira,
  fetchPacotes,
  simularAprovacaoPix,
} from "../lib/api";
import { formatCredits, formatReais } from "../lib/format";

export function CarteiraPage() {
  const [saldo, setSaldo] = useState<number | null>(null);
  const [extrato, setExtrato] = useState<
    Array<{ id: string; delta: number; tipo: string; produto: string; criado_em: number }>
  >([]);
  const [pacotes, setPacotes] = useState<Array<{ id: PacoteId; priceReais: number; credits: number }>>(
    [],
  );
  const [pendingPix, setPendingPix] = useState<string | null>(null);
  const [pixInfo, setPixInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [carteira, pkgs] = await Promise.all([fetchCarteira(), fetchPacotes()]);
      setSaldo(carteira.saldo);
      setExtrato(carteira.extrato);
      setPacotes(pkgs.pacotes);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function buyPix(pacoteId: PacoteId) {
    setLoading(true);
    setError(null);
    try {
      const res = await criarPagamentoPix(pacoteId);
      setPendingPix(res.pagamentoId);
      setPixInfo(res.copiaECola.slice(0, 80) + "…");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function approvePix() {
    if (!pendingPix) return;
    setLoading(true);
    try {
      await simularAprovacaoPix(pendingPix);
      setPendingPix(null);
      setPixInfo(null);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="page">
      <h1 style={{ fontFamily: "var(--font-display)", marginTop: 0 }}>Carteira de créditos</h1>
      {error ? <div className="error-banner">{error}</div> : null}

      <div className="panel" style={{ marginBottom: "1.25rem" }}>
        <h2>Saldo</h2>
        <p style={{ fontSize: "2rem", margin: 0, color: "var(--ambar)", fontWeight: 700 }}>
          {saldo === null ? "…" : `${formatCredits(saldo)} créditos`}
        </p>
        <p className="muted">Conta demo com bônus de cadastro. Compre pacotes via Pix mock.</p>
      </div>

      <WalletSection title="Pacotes">
        <div className="grid-2">
          {pacotes.map((p) => (
            <PackageCard
              key={p.id}
              title={p.id}
              price={formatReais(p.priceReais)}
              credits={formatCredits(p.credits)}
              onBuy={() => buyPix(p.id)}
              disabled={loading}
            />
          ))}
        </div>
        {pixInfo ? (
          <div style={{ marginTop: "1rem" }}>
            <p className="muted">Pix pendente: {pixInfo}</p>
            <button type="button" className="btn btn-secondary" onClick={approvePix} disabled={loading}>
              Simular aprovação Pix
            </button>
          </div>
        ) : null}
      </WalletSection>

      <WalletSection title="Extrato recente">
        <table className="table">
          <thead>
            <tr>
              <th>Produto</th>
              <th>Tipo</th>
              <th>Δ créditos</th>
            </tr>
          </thead>
          <tbody>
            {extrato.map((row) => (
              <tr key={row.id}>
                <td>{row.produto}</td>
                <td>{row.tipo}</td>
                <td style={{ color: row.delta >= 0 ? "var(--verde-agua)" : "var(--coral)" }}>
                  {row.delta >= 0 ? "+" : ""}
                  {row.delta}
                </td>
              </tr>
            ))}
            {extrato.length === 0 ? (
              <tr>
                <td colSpan={3} className="muted">
                  Nenhum lançamento ainda.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </WalletSection>
    </div>
  );
}

function WalletSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="panel" style={{ marginBottom: "1.25rem" }}>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function PackageCard({
  title,
  price,
  credits,
  onBuy,
  disabled,
}: {
  title: string;
  price: string;
  credits: string;
  onBuy: () => void;
  disabled: boolean;
}) {
  return (
    <div
      style={{
        padding: "1rem",
        borderRadius: "12px",
        border: "1px solid rgba(148,163,184,0.15)",
        background: "rgba(15,76,92,0.35)",
      }}
    >
      <strong style={{ textTransform: "capitalize" }}>{title}</strong>
      <p className="muted" style={{ margin: "0.35rem 0" }}>
        {credits} créditos · {price}
      </p>
      <button type="button" className="btn btn-primary" onClick={onBuy} disabled={disabled}>
        Pagar com Pix
      </button>
    </div>
  );
}