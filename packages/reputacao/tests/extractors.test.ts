import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  extractGoogleMapsAggregates,
  extractInstagramHtmlAggregates,
  extractReclameAquiAggregates,
  extractSiteSignals,
  parseConsumidorGovCsv,
  sinalFromConsumidorGov,
  stripPersonFields,
} from "../src/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function html(name: string) {
  return readFileSync(join(root, "fixtures/html", name), "utf8");
}

describe("extratores com fixtures HTML (sem rede)", () => {
  it("Google Maps extrai nota e qtd sem campos de pessoa", () => {
    const sinal = extractGoogleMapsAggregates(html("google_maps_empresa.html"));
    expect(sinal.metricas.nota_media).toBe(4.6);
    expect(sinal.metricas.qtd_avaliacoes).toBe(128);
    const keys = Object.keys(sinal.metricas).join(",");
    expect(keys).not.toMatch(/maria|joão|reviewer|foto|avatar/i);
    expect(JSON.stringify(sinal)).not.toContain("Maria Silva");
  });

  it("Reclame Aqui extrai nota, reclamações e solução", () => {
    const sinal = extractReclameAquiAggregates(html("reclame_aqui_empresa.html"));
    expect(sinal.metricas.nota_ra).toBe(8.4);
    expect(sinal.metricas.reclamacoes).toBe(42);
    expect(sinal.metricas.indice_solucao_pct).toBe(92);
    expect(JSON.stringify(sinal)).not.toContain("Ana Costa");
  });

  it("Instagram HTML extrai contagens agregadas", () => {
    const sinal = extractInstagramHtmlAggregates(html("instagram_perfil.html"));
    expect(sinal.metricas.media_count).toBe(312);
    expect(sinal.metricas.followers_count).toBe(15400);
    expect(sinal.metricas.last_post_date).toBe("2025-11-10");
    expect(JSON.stringify(sinal)).not.toContain("carlos_foto");
  });

  it("site próprio classifica tom sem PII de depoimento", () => {
    const sinal = extractSiteSignals(html("site_empresa.html"));
    expect(["positivo", "neutro", "negativo", "indefinido"]).toContain(sinal.metricas.tom);
    expect(JSON.stringify(sinal)).not.toContain("Maria");
  });

  it("consumidor.gov CSV vira sinal agregado", () => {
    const csv = readFileSync(
      join(root, "fixtures/consumidor_gov/amostra_reclamacoes.csv"),
      "utf8",
    );
    const rows = parseConsumidorGovCsv(csv);
    expect(rows.length).toBe(4);
    const sinal = sinalFromConsumidorGov(rows[0]);
    expect(sinal.metricas.reclamacoes).toBe(12);
    expect(sinal.metricas.pct_resolvidas).toBe(91.7);
  });
});

describe("stripPersonFields", () => {
  it("remove chaves de pessoa e textos longos", () => {
    const clean = stripPersonFields({
      nota: 4.5,
      reviewer_name: "Fulano",
      comment: "texto",
      qtd: 10,
      essay: "x".repeat(200),
    });
    expect(clean).toEqual({ nota: 4.5, qtd: 10 });
  });
});
