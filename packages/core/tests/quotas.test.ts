import { describe, expect, it } from "vitest";
import {
  ACCOUNT_AI_SOFT_LIMIT,
  GEOMARKET_AI_FRAC,
  SERVICE_FRAC,
  assertGeomarketName,
  decideAiGate,
  decideServiceGate,
  geomarketCap,
} from "../src/quotas.js";

describe("cotas Geo Market", () => {
  it("teto AI = 15% da cota free", () => {
    expect(geomarketCap("ai_neurons")).toBe(Math.floor(10_000 * GEOMARKET_AI_FRAC));
    expect(GEOMARKET_AI_FRAC).toBe(0.15);
  });

  it("serviços = 20% da cota free", () => {
    expect(SERVICE_FRAC).toBe(0.2);
    expect(geomarketCap("kv_writes")).toBe(Math.floor(1000 * 0.2));
  });

  it("sem analytics: IA segue no cap 15% (soft 70% inativo)", () => {
    const d = decideAiGate({
      geomarketUsedToday: 0,
      accountUsedToday: null,
      usageFetchOk: false,
    });
    expect(d.allowed).toBe(true);
    if (d.allowed) {
      expect(d.reason).toBe("ok_without_account_analytics");
      expect(d.accountSoftLimitActive).toBe(false);
    }
  });

  it("desliga com conta >= 70% mesmo abaixo dos 15%", () => {
    const d = decideAiGate({
      geomarketUsedToday: 10,
      accountUsedToday: Math.floor(10_000 * ACCOUNT_AI_SOFT_LIMIT),
      usageFetchOk: true,
    });
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.reason).toBe("account_soft_limit");
  });

  it("corta no teto 15% do Geo Market", () => {
    const cap = geomarketCap("ai_neurons");
    const d = decideAiGate({
      geomarketUsedToday: cap,
      accountUsedToday: 100,
      usageFetchOk: true,
    });
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.reason).toBe("geomarket_cap");
  });

  it("permite dentro dos limites", () => {
    const d = decideAiGate({
      geomarketUsedToday: 50,
      accountUsedToday: 100,
      usageFetchOk: true,
    });
    expect(d.allowed).toBe(true);
  });

  it("429 de serviço ao bater 20%", () => {
    const cap = geomarketCap("d1_writes");
    const g = decideServiceGate({ resource: "d1_writes", usedToday: cap });
    expect(g.allowed).toBe(false);
  });

  it("prefixo geomarket-", () => {
    expect(assertGeomarketName("geomarket-api")).toBe(true);
    expect(assertGeomarketName("infotech-geo-market")).toBe(false);
  });
});
