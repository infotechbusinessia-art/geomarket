import { describe, expect, it } from "vitest";
import { atividadeDe } from "../src/rotas/previa.js";

describe("Em atividade", () => {
  const hoje = new Date("2027-01-02T00:00:00Z");
  it("classifica pela data da última avaliação", () => {
    expect(atividadeDe(JSON.stringify({ nota_data: "2026-11-20" }), hoje)?.situacao).toBe("ativa");
    expect(atividadeDe(JSON.stringify({ nota_data: "2025-06-01" }), hoje)?.situacao).toBe("incerta");
    expect(atividadeDe(JSON.stringify({ nota_data: "2024-01-01" }), hoje)?.situacao).toBe("possivelmente_fechada");
  });
  it("fechado permanente vence a data, e sem data não mostra nada", () => {
    expect(atividadeDe(JSON.stringify({ fechado_permanente: true, nota_data: "2026-12-01" }), hoje)?.situacao).toBe("fechada");
    expect(atividadeDe(JSON.stringify({ nota: 4.2 }), hoje)).toBeNull();
    expect(atividadeDe("nao json", hoje)).toBeNull();
  });
});
