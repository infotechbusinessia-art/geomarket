import { compactar } from "@infotech/core";
import { describe, expect, it } from "vitest";
import { lerRegistros } from "../src/dados/registros.js";
import { montar, VERSAO } from "./apoio.js";

/* Linhas de SP em fixtures/pacote: 1, 3 e 6 são empresas comuns; 4 é pessoa natural. */

const ROBO_TOKEN = "segredo-dos-robos-com-24-letras";
const robo = { authorization: `Bearer ${ROBO_TOKEN}` };

describe("sinais dos robôs para os filtros (/api/enriquecimento/sinais)", () => {
  it("devolve só as linhas com site, cardápio ou nota, sem nome nem CNPJ, e bate com a prévia", async () => {
    const m = montar({ ROBO_TOKEN });
    const regs = await lerRegistros(m.env, VERSAO, "SP", [1, 3, 4, 6]);
    const por = new Map(regs.map((r) => [r.linha, r]));
    const item = (linha: number, extra: Record<string, unknown>) => {
      const r = por.get(linha)!;
      return { cnpj: r.cnpj, linha, uf: "SP", municipio: r.municipio, cnae: r.cnae, nome: r.fantasia || r.razao, pn: r.pn, frentes: [{ frente: "B", estado: "achou", fonte: "site", em: 1_790_000_000 }], ...extra };
    };
    const grav = await m.cliente(
      "/api/robos/enriquecimento",
      {
        versao: VERSAO,
        empresas: [
          item(1, { site: "https://bella.com.br/", cardapio_url: "https://bella.com.br/cardapio", cardapio_itens: 3 }),
          item(3, { nota: 4.4, avaliacoes: 20 }),
          item(6, {}),
          item(4, { site: "https://pessoa.example/", pn: true }),
        ],
      },
      robo,
    );
    expect(grav.status).toBe(200);

    const r = await m.cliente("/api/enriquecimento/sinais?uf=SP");
    expect(r.status).toBe(200);
    const j = r.json as { site: number[]; cardapio: number[]; nota: number[]; versao: string };
    expect(j.versao).toBe(VERSAO);
    expect(j.site).toEqual([1]);
    expect(j.cardapio).toEqual([1]);
    expect(j.nota).toEqual([3]);
    // Empresário individual (linha 4) nunca entra.
    expect([...j.site, ...j.cardapio, ...j.nota]).not.toContain(4);
    for (const reg of regs) expect(r.texto).not.toContain(reg.cnpj);

    // Mesma resposta que a prévia dá para cada linha.
    const p = await m.cliente(`/api/previa?uf=SP&l=${compactar([1, 3, 6])}`);
    const prev = (p.json as { empresas: Array<{ linha: number; site?: boolean; cardapio?: boolean }> }).empresas;
    expect(prev.length).toBe(3);
    for (const e of prev) {
      expect(Boolean(e.site)).toBe(j.site.includes(e.linha));
      expect(Boolean(e.cardapio)).toBe(j.cardapio.includes(e.linha));
    }
  });

  it("recusa UF inválida e outra UF vem vazia", async () => {
    const m = montar({ ROBO_TOKEN });
    expect((await m.cliente("/api/enriquecimento/sinais?uf=XX")).status).toBe(400);
    const r = await m.cliente("/api/enriquecimento/sinais?uf=AC");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ site: [], cardapio: [], nota: [] });
  });
});
