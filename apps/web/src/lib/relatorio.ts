import { NENHUM } from "@infotech/core";
import { jsPDF } from "jspdf";
import { consumoPorSetor } from "../mapa/camadas";
import { porBairro, type Achados, type Mercado } from "./busca";
import type { Consulta } from "./consulta";
import { capitalizar, numero, reaisInteiros } from "./formato";
import { descreverMercado, mesPorExtenso } from "./mercado";
import { brasil, categorias, consumo, estado, municipio } from "./pacote";
import { arredondar } from "@infotech/mercado";

const AZUL = "#1d4ed8";
const TINTA = "#0f1b33";
const APAGADO = "#53617b";
const MARGEM = 18;
const LARGURA = 210 - 2 * MARGEM;

type Tabela = { titulo: string; colunas: string[]; linhas: string[][] };

/** Bairros com mais consumo, compradores e concorrentes. Só quando a busca é de uma cidade. */
async function melhoresBairros(c: Consulta, achados: Achados | null): Promise<Tabela | null> {
  if (c.cidade === null || c.area.tipo !== "tudo") return null;
  const [e, ks, tabela] = await Promise.all([estado(c.uf), categorias(), consumo()]);
  const i = e.ib.indexOf(c.cidade);
  const k = ks.findIndex((x) => x.id === c.vendo);
  if (i < 0 || k < 0) return null;
  const m = await municipio(e, i);
  const n = m.b.n.length;
  if (n < 2) return null;
  const setores = consumoPorSetor(m, tabela.ufs[c.uf]!.coef[k]!.map((x) => x * tabela.ipca[k]!));
  const gasto = new Float64Array(n);
  m.s.b.forEach((b, s) => b !== NENHUM && (gasto[b]! += setores[s]!));
  const rivais = new Float64Array(n);
  for (const t of [m.conc[String(k)] ?? [], m.cmei[String(k)] ?? []]) for (let j = 0; j < t.length; j += 2) rivais[t[j]!]! += t[j + 1]!;
  const compradores = achados && porBairro(achados, i, n);
  const ordem = [...gasto.keys()].filter((b) => gasto[b]! > 0).sort((a, b) => gasto[b]! - gasto[a]!).slice(0, 12);
  return {
    titulo: "Bairros com mais consumo",
    colunas: ["Bairro", "Consumo por mês", "Compradores", "Concorrentes"],
    linhas: ordem.map((b) => [
      capitalizar(m.b.n[b]!),
      reaisInteiros(arredondar(gasto[b]!)),
      compradores ? numero(compradores[b]!) : "-",
      numero(rivais[b]!),
    ]),
  };
}

export async function gerarRelatorio({
  c,
  titulo,
  lugar,
  mercado,
  achados,
}: {
  c: Consulta;
  titulo: string;
  lugar: string;
  mercado: Mercado;
  achados: Achados | null;
}): Promise<void> {
  const [br, tabela, bairros] = await Promise.all([brasil(), consumo(), melhoresBairros(c, achados)]);
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  let y = MARGEM;
  const espaco = (altura: number) => {
    if (y + altura <= 297 - MARGEM) return;
    pdf.addPage();
    y = MARGEM;
  };
  const escrever = (texto: string, tamanho: number, cor = TINTA, peso: "normal" | "bold" = "normal", largura = LARGURA) => {
    pdf.setFont("helvetica", peso).setFontSize(tamanho).setTextColor(cor);
    const linhas = pdf.splitTextToSize(texto, largura) as string[];
    const passo = tamanho * 0.46;
    espaco(linhas.length * passo);
    linhas.forEach((l) => {
      pdf.text(l, MARGEM, y + tamanho * 0.3);
      y += passo;
    });
  };
  const secao = (texto: string) => {
    espaco(24);
    y += 6;
    escrever(texto, 13, TINTA, "bold");
    y += 2;
  };

  pdf.setFillColor(AZUL).rect(0, 0, 210, 6, "F");
  escrever("Info Tech BI Geo Market", 10, AZUL, "bold");
  y += 3;
  escrever(`Mercado de ${mercado.categoria!.nome.toLowerCase()} em ${lugar}`, 20, TINTA, "bold");
  y += 1;
  escrever(`${titulo}. Base de ${mesPorExtenso(br.versao)}. Gerado em ${new Date().toLocaleDateString("pt-BR")}.`, 10, APAGADO);

  secao("Os números");
  const dados = descreverMercado(mercado);
  if (achados) {
    dados.unshift({
      rotulo: "Possíveis compradores",
      valor: numero(achados.total),
      nota: `${numero(achados.telefone)} com telefone e ${numero(achados.email)} com e-mail informados à Receita Federal`,
    });
  }
  for (const d of dados) {
    espaco(14);
    pdf.setDrawColor("#d9e0eb").line(MARGEM, y, MARGEM + LARGURA, y);
    y += 2.5;
    const topo = y;
    escrever(d.rotulo, 10.5, APAGADO, "normal", 60);
    y = topo;
    pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(TINTA).text(d.valor, MARGEM + 64, y + 3.6);
    y += 6;
    if (d.nota) {
      pdf.setFont("helvetica", "normal").setFontSize(9).setTextColor(APAGADO);
      const notas = pdf.splitTextToSize(d.nota, LARGURA - 64) as string[];
      pdf.text(notas, MARGEM + 64, y + 2);
      y += notas.length * 4.2;
    }
    y += 2;
  }

  const totalFamilias = mercado.familias.reduce((a, b) => a + b, 0);
  if (totalFamilias) {
    secao("Famílias por renda da casa");
    const maior = Math.max(...mercado.familias);
    mercado.familias.forEach((f, i) => {
      espaco(7);
      pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(TINTA);
      pdf.text(tabela.classes[i]!, MARGEM, y + 3.5);
      pdf.setFillColor(AZUL).rect(MARGEM + 74, y + 0.6, Math.max(0.4, (70 * f) / maior), 3.8, "F");
      pdf.text(`${numero(arredondar(f))} (${Math.round((100 * f) / totalFamilias)}%)`, MARGEM + LARGURA, y + 3.5, { align: "right" });
      y += 6.4;
    });
  }

  if (bairros) {
    secao(bairros.titulo);
    const x = [MARGEM, MARGEM + 112, MARGEM + 143, MARGEM + LARGURA];
    const linha = (celulas: string[], cor: string, peso: "normal" | "bold") => {
      espaco(7);
      pdf.setFont("helvetica", peso).setFontSize(10).setTextColor(cor);
      celulas.forEach((t, i) => pdf.text(t.slice(0, 44), x[i]!, y + 3.5, { align: i ? "right" : "left" }));
      y += 6.2;
      pdf.setDrawColor("#e6ebf3").line(MARGEM, y - 0.8, MARGEM + LARGURA, y - 0.8);
    };
    linha(bairros.colunas, APAGADO, "bold");
    bairros.linhas.forEach((l) => linha(l, TINTA, "normal"));
  }

  secao("Como foi calculado");
  [
    `Compradores e concorrentes: empresas ativas no cadastro de CNPJ da Receita Federal em ${mesPorExtenso(br.versao)}. MEI entra só em contagem. Quem é comprador ou concorrente foi definido pela atividade principal declarada, que pode não refletir o que a empresa faz hoje.`,
    `Consumo: famílias de cada faixa de renda na área (Censo 2022 e estimativa de população de 2026) vezes o gasto médio da faixa no estado (POF 2024-2025 do IBGE), com preços corrigidos pelo IPCA de ${mesPorExtenso(tabela.precos_de)} a ${mesPorExtenso(tabela.corrigido_ate)}. A renda de cada área é estimada, e a faixa mostrada cobre esse erro e o da pesquisa.`,
    "O consumo é o das famílias que moram na área. Não inclui turistas, quem só trabalha ali nem compras de empresas.",
    "A parte de uma empresa nova supõe que todos vendem o mesmo tanto. Na prática, localização, preço e tamanho mudam esse resultado.",
  ].forEach((t) => {
    escrever(t, 9.5, APAGADO);
    y += 2;
  });

  const paginas = pdf.getNumberOfPages();
  for (let p = 1; p <= paginas; p++) {
    pdf.setPage(p).setFont("helvetica", "normal").setFontSize(8.5).setTextColor(APAGADO);
    pdf.text(`Info Tech BI Geo Market. Fontes: Receita Federal e IBGE. Página ${p} de ${paginas}`, MARGEM, 289);
  }
  pdf.save(`mercado-${titulo.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").slice(0, 60)}.pdf`);
}

