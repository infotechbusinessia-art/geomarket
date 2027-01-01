import { compactar } from "@infotech/core";
import { describe, expect, it } from "vitest";
import { lerRegistros } from "../src/dados/registros.js";
import { CODIGO_ADMIN, EMAIL_ADMIN, montar, VERSAO } from "./apoio.js";

const ROBO_TOKEN = "segredo-dos-robos-com-24-letras";
const robo = { authorization: `Bearer ${ROBO_TOKEN}` };

describe("geocodificação Nominatim (/api/robos/geo) e prévia enriquecida (/api/previa)", () => {
  it("grava coordenadas válidas, mantém sempre a melhor precisão e rejeita fora do Brasil", async () => {
    const m = montar({ ROBO_TOKEN });
    const [r1] = await lerRegistros(m.env, VERSAO, "SP", [1]);
    const nav = m.navegador();

    // Sem token -> 401
    expect((await nav("/api/robos/geo", { itens: [] })).status).toBe(401);

    // Grava nível 2 (rua) + tenta gravar fora do Brasil (ignorado)
    const res1 = await nav(
      "/api/robos/geo",
      {
        itens: [
          { cnpj: r1!.cnpj, uf: "SP", pn: false, lat: -23.5505, lon: -46.6333, nivel: 2, precisao: "rua", fonte: "nominatim" },
          { cnpj: "11111111000191", uf: "SP", pn: false, lat: 48.8566, lon: 2.3522, nivel: 1, precisao: "rooftop", fonte: "nominatim" },
        ],
      },
      robo,
    );
    expect(res1.status).toBe(200);
    expect((res1.json as { gravados: number }).gravados).toBe(1);

    // Melhora para nível 1 (rooftop)
    await nav(
      "/api/robos/geo",
      { itens: [{ cnpj: r1!.cnpj, uf: "SP", pn: false, lat: -23.551, lon: -46.634, nivel: 1, precisao: "rooftop", fonte: "nominatim" }] },
      robo,
    );
    // Tentativa de piorar para nível 3 (cep) não sobrescreve
    await nav(
      "/api/robos/geo",
      { itens: [{ cnpj: r1!.cnpj, uf: "SP", pn: false, lat: -23.5, lon: -46.6, nivel: 3, precisao: "cep", fonte: "nominatim" }] },
      robo,
    );

    const row = m.banco.sql.prepare("SELECT nivel, precisao, lat FROM geo_enriquecimento WHERE cnpj = ?").get(r1!.cnpj) as {
      nivel: number;
      precisao: string;
      lat: number;
    };
    expect(row.nivel).toBe(1);
    expect(row.precisao).toBe("rooftop");
    expect(row.lat).toBe(-23.551);
  });

  it("POST /api/robos/geo limita natureza 2135 (pn=true, natureza=2135 ou pn omitido) no máximo a bairro (nivel 4)", async () => {
    const m = montar({ ROBO_TOKEN });
    const nav = m.navegador();

    const res = await nav(
      "/api/robos/geo",
      {
        itens: [
          { cnpj: "10000000000101", uf: "SP", pn: true, lat: -23.55, lon: -46.63, nivel: 1, precisao: "rooftop", fonte: "nominatim" },
          { cnpj: "20000000000102", uf: "SP", pn: false, natureza: "2135", lat: -23.55, lon: -46.63, nivel: 2, precisao: "rua", fonte: "nominatim" },
          { cnpj: "30000000000103", uf: "SP", lat: -23.55, lon: -46.63, nivel: 1, precisao: "rooftop", fonte: "nominatim" },
        ],
      },
      robo,
    );
    expect(res.status).toBe(200);
    expect((res.json as { gravados: number }).gravados).toBe(3);

    for (const cnpj of ["10000000000101", "20000000000102", "30000000000103"]) {
      const row = m.banco.sql.prepare("SELECT nivel, precisao FROM geo_enriquecimento WHERE cnpj = ?").get(cnpj) as {
        nivel: number;
        precisao: string;
      };
      expect(row.nivel).toBe(4);
      expect(row.precisao).toBe("bairro");
    }
  });

  it("/api/previa devolve nota, fonte, precisão geo, respeita teto de 5 CNPJs e mantém regra de privacidade para 2135 (pn)", async () => {
    const m = montar({ ROBO_TOKEN });
    const [pj, ei] = await lerRegistros(m.env, VERSAO, "SP", [1, 4]);
    const nav = m.navegador();

    await nav(
      "/api/robos/enriquecimento",
      {
        versao: VERSAO,
        empresas: [
          {
            cnpj: pj!.cnpj,
            linha: pj!.linha,
            uf: "SP",
            municipio: pj!.municipio,
            cnae: pj!.cnae,
            nome: pj!.fantasia || pj!.razao,
            pn: false,
            nota: 4.7,
            avaliacoes: 312,
            frentes: [{ frente: "D", estado: "achou", fonte: "google_maps", url: "https://maps.google.com/?q=1", em: 1790000000 }],
          },
        ],
      },
      robo,
    );
    await nav(
      "/api/robos/geo",
      {
        itens: [
          { cnpj: pj!.cnpj, uf: "SP", pn: false, lat: -23.551, lon: -46.634, nivel: 1, precisao: "rooftop", fonte: "nominatim" },
          { cnpj: ei!.cnpj, uf: "SP", pn: true, lat: -23.552, lon: -46.635, nivel: 1, precisao: "rooftop", fonte: "nominatim" },
        ],
      },
      robo,
    );

    // Mesmo no D1, o EI já foi gravado no máximo em bairro
    const eiGeo = m.banco.sql.prepare("SELECT nivel, precisao FROM geo_enriquecimento WHERE cnpj = ?").get(ei!.cnpj) as {
      nivel: number;
      precisao: string;
    };
    expect(eiGeo.nivel).toBe(4);
    expect(eiGeo.precisao).toBe("bairro");

    const res = await nav(`/api/previa?uf=SP&l=${encodeURIComponent(compactar([1, 4]))}`);
    expect(res.status).toBe(200);
    const body = res.json as { empresas: Array<Record<string, unknown>> };
    const p1 = body.empresas.find((x) => x.linha === 1)!;
    const p4 = body.empresas.find((x) => x.linha === 4)!;

    expect(p1.reputacao).toEqual({ nota: 4.7, avaliacoes: 312, fonte: "google_maps", url: "https://maps.google.com/?q=1" });
    expect((p1.geo as { nivel: number; precisao: string }).nivel).toBe(1);
    expect((p1.geo as { precisao: string }).precisao).toBe("rooftop");

    // Empresário individual (2135): nunca sai com rua nem precisão melhor que bairro
    expect(p4.rua).toBeNull();
    expect((p4.geo as { nivel: number }).nivel).toBeGreaterThanOrEqual(4);
    expect((p4.geo as { precisao: string }).precisao).toBe("bairro");

    // Teto de 5 CNPJs por chamada em /api/previa
    const res8 = await nav(`/api/previa?uf=SP&l=${encodeURIComponent(compactar([1, 2, 3, 4, 5, 6, 7, 8]))}`);
    expect(res8.status).toBe(200);
    expect((res8.json as { empresas: unknown[] }).empresas.length).toBeLessThanOrEqual(5);
  });

  it("admin filtra empresas por CNAE e exibe dados de geo no detalhe", async () => {
    const m = montar({ ROBO_TOKEN });
    const [pj] = await lerRegistros(m.env, VERSAO, "SP", [1]);
    const nav = m.navegador();
    await nav(
      "/api/robos/enriquecimento",
      {
        versao: VERSAO,
        empresas: [
          {
            cnpj: pj!.cnpj,
            linha: pj!.linha,
            uf: "SP",
            municipio: pj!.municipio,
            cnae: pj!.cnae,
            nome: pj!.fantasia || pj!.razao,
            pn: false,
            frentes: [{ frente: "A", estado: "nao_achou", fonte: "ceis", em: 1790000000 }],
          },
        ],
      },
      robo,
    );
    await nav(
      "/api/robos/geo",
      { itens: [{ cnpj: pj!.cnpj, uf: "SP", pn: false, lat: -23.551, lon: -46.634, nivel: 1, precisao: "rooftop", fonte: "nominatim" }] },
      robo,
    );

    const admin = m.navegador();
    await admin("/api/admin/entrar", { email: EMAIL_ADMIN, codigo: CODIGO_ADMIN });

    const lista = await admin(`/api/admin/empresas?cnae=${pj!.cnae.slice(0, 2)}`);
    expect(lista.status).toBe(200);
    expect((lista.json as { empresas: unknown[] }).empresas.length).toBe(1);

    const det = await admin(`/api/admin/empresas/${pj!.cnpj}`);
    expect(det.status).toBe(200);
    const detBody = det.json as { geo: { precisao: string; nivel: number } | null };
    expect(detBody.geo?.precisao).toBe("rooftop");
    expect(detBody.geo?.nivel).toBe(1);
  });
});
