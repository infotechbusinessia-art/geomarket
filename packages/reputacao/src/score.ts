import type { ExplicacaoComponente, NotaReputacao, SinalAgregado } from "./types.js";

const CICLO = 30;

function clamp(n: number, lo = 0, hi = 100): number {
  return Math.max(lo, Math.min(hi, n));
}

function fromSinal(s: SinalAgregado): ExplicacaoComponente | null {
  switch (s.fonte) {
    case "consumidor_gov": {
      const nota = Number(s.metricas.nota_media);
      const pct = Number(s.metricas.pct_resolvidas);
      if (!Number.isFinite(nota) && !Number.isFinite(pct)) return null;
      const pontos = clamp(
        (Number.isFinite(nota) ? (nota / 5) * 60 : 30) +
          (Number.isFinite(pct) ? (pct / 100) * 40 : 20),
      );
      return {
        fonte: s.fonte,
        peso: 0.35,
        pontos,
        resumo: `Consumidor.gov: nota ${Number.isFinite(nota) ? nota : "—"} · ${Number.isFinite(pct) ? pct : "—"}% resolvidas`,
      };
    }
    case "google_maps_scrape": {
      const nota = Number(s.metricas.nota_media);
      const qtd = Number(s.metricas.qtd_avaliacoes);
      if (!Number.isFinite(nota)) return null;
      const volumeBoost = Number.isFinite(qtd) ? Math.min(20, Math.log10(qtd + 1) * 10) : 0;
      return {
        fonte: s.fonte,
        peso: 0.25,
        pontos: clamp((nota / 5) * 80 + volumeBoost),
        resumo: `Maps: ${nota}★ (${Number.isFinite(qtd) ? qtd : 0} avaliações)`,
      };
    }
    case "reclame_aqui_scrape": {
      const nota = Number(s.metricas.nota_ra);
      const sol = Number(s.metricas.indice_solucao_pct);
      if (!Number.isFinite(nota) && !Number.isFinite(sol)) return null;
      return {
        fonte: s.fonte,
        peso: 0.2,
        pontos: clamp(
          (Number.isFinite(nota) ? (nota / 10) * 70 : 35) +
            (Number.isFinite(sol) ? (sol / 100) * 30 : 0),
        ),
        resumo: `Reclame Aqui: ${Number.isFinite(nota) ? nota : "—"}/10 · solução ${Number.isFinite(sol) ? sol : "—"}%`,
      };
    }
    case "instagram_graph":
    case "instagram_scrape": {
      const followers = Number(s.metricas.followers_count);
      if (!Number.isFinite(followers) || followers <= 0) return null;
      return {
        fonte: s.fonte,
        peso: 0.1,
        pontos: clamp(Math.log10(followers + 1) * 25),
        resumo: `Instagram: ${followers} seguidores`,
      };
    }
    case "site_proprio": {
      const tom = String(s.metricas.tom || "indefinido");
      const map: Record<string, number> = {
        positivo: 85,
        neutro: 60,
        negativo: 25,
        indefinido: 50,
      };
      return {
        fonte: s.fonte,
        peso: 0.1,
        pontos: map[tom] ?? 50,
        resumo: `Site próprio: tom ${tom}`,
      };
    }
    default:
      return null;
  }
}

/** Combina sinais em nota 0–100 com pesos e explicação. */
export function computeReputationScore(sinais: SinalAgregado[]): NotaReputacao {
  const componentes = sinais
    .map(fromSinal)
    .filter((c): c is ExplicacaoComponente => c != null);

  const pesoTotal = componentes.reduce((a, c) => a + c.peso, 0) || 1;
  const nota = clamp(
    componentes.reduce((a, c) => a + (c.pontos * c.peso) / pesoTotal, 0),
  );

  return {
    nota: Math.round(nota * 10) / 10,
    componentes,
    sinais,
    atualizado_em: new Date().toISOString(),
    ciclo_dias: CICLO,
  };
}
