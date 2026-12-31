import { interpretar, nomeDoSetor, normalizar, subtiposNoTexto, UFS } from "@infotech/core";
import { analisar, buscar, BuscaGrande, contarPorMunicipio } from "./busca";
import { escreverConsulta, lerConsulta, type Consulta } from "./consulta";
import { DUVIDAS, type Acao } from "./duvidas";
import { empresas, numero, plural } from "./formato";
import { descreverMercado } from "./mercado";
import { brasil, categorias, cidades, cnae, estado, municipio, subtipos } from "./pacote";

export type Resposta = { texto: string; acoes: Acao[] };

const link = (c: Consulta, extra = "") => `/buscar?${escreverConsulta(c)}${extra}`;

/** As cidades do estado com mais empresas, e a posição da escolhida. */
async function cidadesCom(uf: string, codigos: string[], cidade: number | null, tipos: string[] = []) {
  const [e, { n }] = await Promise.all([estado(uf), contarPorMunicipio(uf, codigos, tipos)]);
  const ordem = e.ib.map((ib, i) => ({ ib, nome: e.nome[i]!, n: n[i]! })).sort((a, b) => b.n - a.n);
  return {
    total: ordem.reduce((s, x) => s + x.n, 0),
    primeiras: ordem.slice(0, 5).map((x) => `${x.nome} (${numero(x.n)})`).join(", "),
    posicao: cidade === null ? 0 : ordem.findIndex((x) => x.ib === cidade) + 1,
    daCidade: ordem.find((x) => x.ib === cidade)?.n ?? 0,
  };
}

/** Resposta calculada da base, sem IA. É também a única fonte de fatos dada à IA. */
export async function responder(pergunta: string): Promise<Resposta> {
  const [cs, cn, ks, ts] = await Promise.all([cidades(), cnae(), categorias(), subtipos()]);
  const { uf, cidade, setor, categoria: produto } = interpretar(pergunta, cs, cn, ks);
  const texto = normalizar(pergunta);
  // "pizzarias em Campinas": o tipo é mais exato que o setor, que juntaria todos os restaurantes.
  // Com "vendo" ou "quem compra", a frase fala do produto.
  const tipos = produto && /\b(vend|revend|compr|fornec)/.test(texto) ? [] : subtiposNoTexto(pergunta, ts.subtipos).slice(0, 3);
  const categoria = tipos.length ? null : produto;
  const lugarCitado = uf !== null || cidade !== null;

  if (!lugarCitado) {
    const duvida = DUVIDAS.find((d) => d.quando.test(texto));
    if (duvida && !(categoria || setor || tipos.length)) return { texto: duvida.resposta, acoes: [duvida.acao] };
  }
  if (!lugarCitado && !categoria && !setor && !tipos.length) {
    const br = await brasil();
    const ufs = Object.entries(br.ufs).sort(([, a], [, b]) => b.v - a.v);
    return {
      texto: `Não identifiquei uma cidade, um setor nem um produto na sua pergunta. A base tem ${empresas(ufs.reduce((s, [, u]) => s + u.v, 0))} à venda no Brasil. Os estados com mais são ${ufs.slice(0, 3).map(([k, u]) => `${UFS[k]!.nome} (${numero(u.v)})`).join(", ")}. Pergunte, por exemplo: “quem compra queijo em Campinas?”`,
      acoes: [{ rotulo: "Abrir a busca", href: "/buscar" }],
    };
  }

  const c: Consulta = { ...lerConsulta(new URLSearchParams()), uf: uf ?? "SP", cidade, vendo: categoria, setores: setor && !categoria && !tipos.length ? [setor] : [], sub: tipos.map((t) => t.chave) };
  const e = await estado(c.uf);
  const i = cidade === null ? -1 : e.ib.indexOf(cidade);
  const onde = i >= 0 ? `${e.nome[i]} (${c.uf})` : UFS[c.uf]!.nome;
  const semLugar = lugarCitado ? "" : ` Como você não disse o lugar, os números são de ${UFS[c.uf]!.nome}.`;

  if (categoria) {
    const k = ks.find((x) => x.id === categoria)!;
    const [mercado, achados] = await Promise.all([
      analisar(c),
      k.compradores.length
        ? buscar(c, 4_000_000).catch((erro) => {
            if (erro instanceof BuscaGrande) return null;
            throw erro;
          })
        : null,
    ]);
    const compradores = achados
      ? `${empresas(achados.total)} costumam comprar ${k.nome.toLowerCase()} em ${onde}: ${numero(achados.telefone)} têm telefone e ${numero(achados.email)} têm e-mail.`
      : k.compradores.length
        ? `Em ${onde}, ${empresas((await cidadesCom(c.uf, k.compradores, cidade)).total)} costumam comprar ${k.nome.toLowerCase()}, contando empresários individuais.`
        : `${k.nome} são vendidos direto ao consumidor.`;
    return {
      texto: [compradores + semLugar, ...descreverMercado(mercado).slice(2).map((d) => `${d.rotulo}: ${d.valor}.`)].join(" "),
      acoes: [
        { rotulo: k.compradores.length ? "Ver quem compra" : "Ver no mapa", href: link(c) },
        { rotulo: "Ver o mercado", href: link(c, "&ver=mercado") },
      ],
    };
  }

  if (tipos.length || setor) {
    const nome = tipos.length ? tipos.map((t) => t.nome).join(" e ") : (nomeDoSetor(cn, setor!) ?? "Setor");
    const r = await cidadesCom(c.uf, c.setores, cidade, c.sub);
    const comum = `As cidades de ${UFS[c.uf]!.nome} com mais são ${r.primeiras}.`;
    return {
      texto:
        cidade === null
          ? `${nome} em ${onde}: ${empresas(r.total)}, contando empresários individuais.${semLugar} ${comum}`
          : `${nome} em ${onde}: ${empresas(r.daCidade)}, contando empresários individuais. É a ${r.posicao}ª cidade do estado ${tipos.length ? "neste tipo de negócio" : "neste setor"}. ${comum}`,
      acoes: [{ rotulo: "Ver as empresas", href: link(c) }],
    };
  }

  if (i >= 0) {
    const m = await municipio(e, i);
    const setores = (m.l?.d ?? []).map((dv, j) => ({ nome: nomeDoSetor(cn, String(dv).padStart(2, "0")), n: m.l!.n[j]! }));
    const maiores = setores.sort((a, b) => b.n - a.n).slice(0, 5).map((s) => `${s.nome} (${numero(s.n)})`).join(", ");
    return {
      texto: `${onde} tem ${empresas(e.v[i]!)} à venda e ${plural(e.mei[i]!, "MEI", "MEIs")}, que não vendemos. Os setores com mais empresas são ${maiores}. A cidade tem ${numero(e.pop[i]!)} moradores.`,
      acoes: [{ rotulo: `Ver ${e.nome[i]}`, href: link(c) }],
    };
  }
  const r = await cidadesCom(c.uf, [], null);
  return {
    texto: `${onde} tem ${empresas(r.total)} à venda. As cidades com mais são ${r.primeiras}. Diga um setor ou um produto para eu detalhar.`,
    acoes: [{ rotulo: "Ver no mapa", href: link(c, "&ver=mapa") }],
  };
}
