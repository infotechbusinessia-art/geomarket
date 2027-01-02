import { afterEach, describe, expect, it, vi } from "vitest";
import { limparCacheRobosPainel, proximoAgendado, situacaoDaFrente, ultimoAgendado, type RoboLinha } from "../src/admin/robos_painel.js";
import { CODIGO_ADMIN, EMAIL_ADMIN, montar } from "./apoio.js";

const entrar = { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN };

afterEach(() => {
  vi.unstubAllGlobals();
  limparCacheRobosPainel();
});

describe("painel de robôs do admin", () => {
  it("sem sessão de admin responde 401", async () => {
    const { cliente } = montar();
    expect((await cliente("/api/admin/robos-painel")).status).toBe(401);
  });

  it("com admin devolve agregados, sem CNPJ nem nome, e usa o cache", async () => {
    const chamadas: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      chamadas.push(String(url));
      return new Response(
        JSON.stringify({
          workflow_runs: [
            { path: ".github/workflows/enriquecimento.yml", event: "schedule", status: "completed", conclusion: "success", run_started_at: new Date().toISOString(), updated_at: new Date().toISOString(), html_url: "https://github.com/x" },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    });
    const { cliente } = montar();
    expect((await cliente("/api/admin/entrar", entrar)).status).toBe(200);
    const r = await cliente("/api/admin/robos-painel");
    expect(r.status).toBe(200);
    expect(r.json.frentes.map((f: { frente: string }) => f.frente)).toEqual(["A", "B", "C", "D", "G"]);
    expect(r.json.fluxos).toHaveLength(4);
    expect(r.json.fluxos[0].situacao).toBe("ok");
    expect(Array.isArray(r.json.evolucao)).toBe(true);
    expect(r.json.cotas.d1_escritas.teto).toBeGreaterThan(0);
    expect(r.texto).not.toMatch(/\b[0-9A-Z]{12}\d{2}\b/);
    expect(r.resposta.headers.get("cache-control")).toContain("no-store");
    const de_novo = await cliente("/api/admin/robos-painel");
    expect(de_novo.json.cache).toBe(true);
    expect(chamadas).toHaveLength(4);
  });

  it("GitHub fora do ar não derruba o painel", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("sem rede");
    });
    const { cliente } = montar();
    await cliente("/api/admin/entrar", entrar);
    const r = await cliente("/api/admin/robos-painel");
    expect(r.status).toBe(200);
    expect(r.json.github.ok).toBe(false);
  });
});

describe("agenda e situação", () => {
  const enr = { horas: [2, 8, 14, 20], minuto: 23 };
  it("calcula o próximo e o último horário agendado", () => {
    const t = Date.UTC(2027, 0, 1, 10, 0) / 1000;
    expect(proximoAgendado(enr, t)).toBe(Date.UTC(2027, 0, 1, 14, 23) / 1000);
    expect(ultimoAgendado(enr, t)).toBe(Date.UTC(2027, 0, 1, 8, 23) / 1000);
    const mensal = { horas: [9], minuto: 17, dias: [10, 28] as [number, number] };
    expect(proximoAgendado(mensal, Date.UTC(2027, 0, 1, 0, 0) / 1000)).toBe(Date.UTC(2027, 0, 10, 9, 17) / 1000);
  });

  const linha = (estado: string, atualizado_em: number): RoboLinha => ({ frente: "B", uf: "SP", estado, fila: 0, feitos: 0, achados: 0, erros: 0, bloqueios: 0, detalhe: "", ultimo_sucesso: null, atualizado_em });
  it("marca rodando, erro, desligada e atrasado", () => {
    const ts = Date.UTC(2027, 0, 2, 12, 0) / 1000;
    expect(situacaoDaFrente([linha("rodando", ts)], false, null, ts, enr)).toBe("rodando");
    expect(situacaoDaFrente([linha("ok", ts - 60)], true, null, ts, enr)).toBe("rodando");
    expect(situacaoDaFrente([linha("erro", ts - 60)], false, null, ts, enr)).toBe("erro");
    expect(situacaoDaFrente([linha("desligada", ts - 60)], false, null, ts, enr)).toBe("desligada");
    expect(situacaoDaFrente([linha("ok", ts - 60)], false, null, ts, enr)).toBe("ok");
    expect(situacaoDaFrente([linha("ok", ts - 30 * 3600)], false, null, ts, enr)).toBe("atrasado");
    expect(situacaoDaFrente([], false, null, ts, enr)).toBe("nunca_rodou");
  });
});
