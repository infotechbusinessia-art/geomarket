import { cleanCnpj, validateCnpj } from "@infotech/core";

type Celula = unknown;

/** CNPJs válidos e sem repetição achados em uma planilha ou em texto livre. */
export function extrairCnpjs(linhas: Celula[][]): string[] {
  const achados = new Set<string>();
  const coluna = linhas[0]?.findIndex((c) => /cnpj/i.test(String(c ?? ""))) ?? -1;

  for (const linha of linhas) {
    for (const celula of coluna >= 0 ? [linha[coluna]] : linha) {
      const cnpj = lerCnpj(celula, coluna >= 0);
      if (cnpj) achados.add(cnpj);
    }
  }
  return [...achados];
}

function lerCnpj(celula: Celula, colunaDeCnpj: boolean): string | null {
  if (celula == null) return null;
  let limpo = cleanCnpj(String(celula));
  // O Excel apaga os zeros à esquerda. Sem saber que a coluna é de CNPJ, completar um
  // número curto poderia transformar um CPF ou telefone em CNPJ válido.
  if (/^\d+$/.test(limpo) && limpo.length < 14 && limpo.length >= (colunaDeCnpj ? 3 : 12)) {
    limpo = limpo.padStart(14, "0");
  }
  return validateCnpj(limpo) ? limpo : null;
}

export function linhasDeTexto(texto: string): string[][] {
  const separador = /[;\t]/.test(texto) ? /[;\t]/ : /,/;
  return texto
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.split(separador).map((c) => c.replace(/^\s*"?|"?\s*$/g, "")));
}

export async function lerArquivo(arquivo: File): Promise<string[]> {
  if (/\.xlsx$/i.test(arquivo.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    return extrairCnpjs(await readSheet(arquivo));
  }
  const bytes = new Uint8Array(await arquivo.arrayBuffer());
  return extrairCnpjs(linhasDeTexto(new TextDecoder("utf-8").decode(bytes)));
}
