import { describe, expect, it } from "vitest";
import {
  SourceGuard,
  computeReputationScore,
  createInstagramGraphConnector,
  extractGoogleMapsAggregates,
  loadConfigFromEnv,
  ordenarFila,
  sinalFromConsumidorGov,
} from "../src/index.js";

describe("travas de fonte", () => {
  it("para a fonte em 429 e não sugere contorno", () => {
    const g = new SourceGuard();
    const r = g.inspectResponse("google_maps_scrape", 429, "rate limit");
    expect(r.blocked).toBe(true);
    expect(g.isStopped("google_maps_scrape")).toBe(true);
    expect(g.getLogs()[0].event).toContain("429");
  });

  it("para a fonte em página com captcha", () => {
    const g = new SourceGuard();
    g.inspectResponse("reclame_aqui_scrape", 200, "<html>please solve captcha</html>");
    expect(g.isStopped("reclame_aqui_scrape")).toBe(true);
  });

  it("scrapers vêm desligados por padrão", () => {
    const cfg = loadConfigFromEnv({});
    expect(cfg.fontesAtivas.google_maps_scrape).toBe(false);
    expect(cfg.fontesAtivas.reclame_aqui_scrape).toBe(false);
    expect(cfg.fontesAtivas.instagram_scrape).toBe(false);
    expect(cfg.fontesAtivas.instagram_graph).toBe(false);
  });

  it("Instagram Graph sem token falha com mensagem clara", async () => {
    const client = createInstagramGraphConnector("");
    await expect(client.fetchBusinessDiscovery("alpha.rest")).rejects.toThrow(
      /INSTAGRAM_GRAPH_TOKEN/,
    );
  });
});

describe("nota de reputação e fila", () => {
  it("combina sinais em 0–100 com explicação", () => {
    const maps = extractGoogleMapsAggregates(
      `<button aria-label="4,6 estrelas 128 avaliações">128 avaliações</button>`,
    );
    const gov = sinalFromConsumidorGov({
      cnpj: "12ABC34501DE35",
      razao: "ALPHA",
      total: 12,
      respondidas: 11,
      pctResolvidas: 91.7,
      notaMedia: 4.2,
      tempoRespostaDias: 3.5,
      periodo: "2025-10",
    });
    const nota = computeReputationScore([gov, maps]);
    expect(nota.nota).toBeGreaterThan(50);
    expect(nota.nota).toBeLessThanOrEqual(100);
    expect(nota.ciclo_dias).toBe(30);
    expect(nota.componentes.length).toBeGreaterThanOrEqual(2);
    expect(nota.componentes.every((c) => c.resumo.length > 0)).toBe(true);
  });

  it("fila prioriza food service PJ em SP", () => {
    const fila = ordenarFila([
      { leadId: 1, cnpj: "a", uf: "RJ", cnae: "5611201", pessoa_natural: false, prioridade: 0 },
      { leadId: 2, cnpj: "b", uf: "SP", cnae: "5611201", pessoa_natural: false, prioridade: 0 },
      { leadId: 3, cnpj: "c", uf: "SP", cnae: "5611201", pessoa_natural: true, prioridade: 0 },
      { leadId: 4, cnpj: "d", uf: "SP", cnae: "4711301", pessoa_natural: false, prioridade: 0 },
    ]);
    expect(fila[0].leadId).toBe(2);
    expect(fila[0].prioridade).toBeGreaterThan(fila[1].prioridade);
  });
});
