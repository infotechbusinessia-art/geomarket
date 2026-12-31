export type Celula = string | number | null | undefined;

/** Abre direto no Excel em português: BOM, ponto e vírgula e quebra de linha do Windows. */
export function gerarCsv(cabecalho: string[], linhas: Celula[][]): string {
  return `\uFEFF${[cabecalho, ...linhas].map((l) => l.map(campoCsv).join(";")).join("\r\n")}\r\n`;
}

function campoCsv(valor: Celula): string {
  if (valor == null) return "";
  if (typeof valor === "number") return String(valor).replace(".", ",");
  // Texto iniciado por estes sinais seria executado como fórmula pelo Excel.
  const texto = /^[=+\-@\t\r]/.test(valor) ? `'${valor}` : valor;
  return /[";\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = "http://schemas.openxmlformats.org";

/** XLSX de uma aba, sem dependências: um ZIP sem compressão com o mínimo que o Excel exige. */
export function gerarXlsx(aba: string, cabecalho: string[], linhas: Celula[][]): Uint8Array {
  const larguras = cabecalho.map((titulo, i) =>
    Math.min(48, Math.max(10, titulo.length + 2, ...linhas.map((l) => String(l[i] ?? "").length + 2))),
  );
  const planilha =
    `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main">` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${larguras.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${[cabecalho, ...linhas].map((l, i) => linhaXml(l, i + 1)).join("")}</sheetData></worksheet>`;

  return zipSemCompressao([
    [
      "[Content_Types].xml",
      `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ],
    [
      "_rels/.rels",
      `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${xml(aba)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      `${XML}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`,
    ],
    ["xl/worksheets/sheet1.xml", planilha],
  ]);
}

function linhaXml(celulas: Celula[], numero: number): string {
  const estilo = numero === 1 ? ' s="1"' : "";
  const colunas = celulas.map((valor, i) => {
    if (valor == null || valor === "") return "";
    const ref = `${letraColuna(i)}${numero}`;
    return typeof valor === "number"
      ? `<c r="${ref}"${estilo}><v>${valor}</v></c>`
      : `<c r="${ref}"${estilo} t="inlineStr"><is><t xml:space="preserve">${xml(valor)}</t></is></c>`;
  });
  return `<row r="${numero}">${colunas.join("")}</row>`;
}

function letraColuna(indice: number): string {
  const antes = Math.floor(indice / 26);
  return (antes ? letraColuna(antes - 1) : "") + String.fromCharCode(65 + (indice % 26));
}

function xml(texto: string): string {
  return texto
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const TABELA_CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(dados: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of dados) c = TABELA_CRC[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipSemCompressao(arquivos: Array<[string, string]>): Uint8Array {
  const utf8 = new TextEncoder();
  const locais: Uint8Array[] = [];
  const centrais: Uint8Array[] = [];
  let posicao = 0;

  for (const [caminho, texto] of arquivos) {
    const nome = utf8.encode(caminho);
    const dados = utf8.encode(texto);
    // versão, bandeira UTF-8, sem compressão, 1º/1/1980, CRC, tamanhos e tamanho do nome
    const comum = [
      [2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x21],
      [4, crc32(dados)], [4, dados.length], [4, dados.length], [2, nome.length], [2, 0],
    ] as Campo[];
    const local = juntar([campos([[4, 0x04034b50], ...comum]), nome, dados]);
    centrais.push(
      juntar([
        campos([[4, 0x02014b50], [2, 20], ...comum, [2, 0], [2, 0], [2, 0], [4, 0], [4, posicao]]),
        nome,
      ]),
    );
    locais.push(local);
    posicao += local.length;
  }

  const central = juntar(centrais);
  const fim = campos([
    [4, 0x06054b50], [2, 0], [2, 0], [2, arquivos.length], [2, arquivos.length],
    [4, central.length], [4, posicao], [2, 0],
  ]);
  return juntar([...locais, central, fim]);
}

type Campo = [bytes: 2 | 4, valor: number];

function campos(lista: Campo[]): Uint8Array {
  const saida = new Uint8Array(lista.reduce((n, [bytes]) => n + bytes, 0));
  const visao = new DataView(saida.buffer);
  let i = 0;
  for (const [bytes, valor] of lista) {
    if (bytes === 2) visao.setUint16(i, valor, true);
    else visao.setUint32(i, valor, true);
    i += bytes;
  }
  return saida;
}

function juntar(partes: Uint8Array[]): Uint8Array {
  const saida = new Uint8Array(partes.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of partes) {
    saida.set(p, i);
    i += p.length;
  }
  return saida;
}
