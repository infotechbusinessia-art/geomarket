import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fonteEmbutida, fonteGithub, SemDados } from "../src/dados/fonte.js";
import { lerRegistros } from "../src/dados/registros.js";
import { montar, VERSAO } from "./apoio.js";

const privado = (nome: string) =>
  new Uint8Array(readFileSync(new URL(`../../../fixtures/pacote/privado/${VERSAO}/${nome}`, import.meta.url)));

/** GitHub de mentira: a release com os arquivos cifrados, redirecionamento e pedaços (Range). */
function github({ completa = true } = {}) {
  const arquivos: Record<string, Uint8Array> = {
    "privado-SP.bin": privado("SP/0.bin"),
    "privado-SP.indice": privado("SP/indice.bin"),
    ...(completa ? { "manifesto.json": new Uint8Array(2) } : {}),
  };
  const nomes = Object.keys(arquivos);
  const pedidos: Array<{ url: string; autorizado: boolean; faixa: string | null }> = [];
  const buscar = (async (url: string, r: RequestInit = {}) => {
    const h = new Headers(r.headers);
    pedidos.push({ url, autorizado: h.has("authorization"), faixa: h.get("range") });
    if (url.endsWith(`/releases/tags/dados-${VERSAO}`)) return Response.json({ id: 9 });
    if (url.includes("/releases/tags/")) return new Response("", { status: 404 });
    if (url.includes("/releases/9/assets")) return Response.json(nomes.map((name, id) => ({ name, id: id + 1 })));
    const asset = url.match(/\/releases\/assets\/(\d+)$/);
    if (asset) return new Response(null, { status: 302, headers: { location: `https://arquivos.exemplo/${nomes[Number(asset[1]) - 1]}` } });
    const corpo = arquivos[url.split("/").at(-1)!]!;
    const [de, ate] = h.get("range")?.match(/\d+/g)?.map(Number) ?? [];
    return de === undefined
      ? new Response(corpo.slice())
      : new Response(corpo.slice(de, ate! + 1), { status: 206 });
  }) as typeof fetch;
  return { buscar, pedidos };
}

describe("de onde vêm os contatos", () => {
  it("do repositório privado, só os blocos pedidos e sem mandar o token para o endereço assinado", async () => {
    const { env } = montar();
    const { buscar, pedidos } = github();
    const doGithub = await lerRegistros(env, VERSAO, "SP", [1, 256], fonteGithub("dono/dados-a", "token", VERSAO, buscar));
    const doDeploy = await lerRegistros(env, VERSAO, "SP", [1, 256], fonteEmbutida(env, VERSAO));
    expect(doGithub).toEqual(doDeploy);
    expect(doGithub[0]).toMatchObject({ linha: 1, cnpj: "20000036000182", fone1: "1125642687" });
    const assinados = pedidos.filter((p) => p.url.startsWith("https://arquivos.exemplo"));
    expect(assinados.every((p) => !p.autorizado)).toBe(true);
    expect(assinados.some((p) => p.faixa)).toBe(true);
    expect(pedidos.filter((p) => p.url.startsWith("https://api.github.com")).every((p) => p.autorizado)).toBe(true);
  });

  it("não usa release pela metade nem mês que não existe", async () => {
    const { buscar } = github({ completa: false });
    await expect(fonteGithub("dono/dados-b", "t", VERSAO, buscar).indice("SP")).rejects.toBeInstanceOf(SemDados);
    await expect(fonteGithub("dono/dados-c", "t", "2020-01", github().buscar).indice("SP")).rejects.toBeInstanceOf(SemDados);
  });
});
