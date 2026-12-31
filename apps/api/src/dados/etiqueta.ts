/**
 * Etiqueta de 32 bits de um CNPJ: Speck64/128 com chave secreta, só a metade alta do bloco.
 * A mesma função existe em src/geomarket/etiqueta.py; os testes dos dois lados usam os mesmos vetores.
 */
export function criarEtiquetador(chave: Uint8Array): (cnpj: string) => number {
  if (chave.length < 16) throw new Error("a chave precisa de pelo menos 16 bytes");
  const v = new DataView(chave.buffer, chave.byteOffset, 16);
  const l = [v.getUint32(4, true), v.getUint32(8, true), v.getUint32(12, true)];
  const k = [v.getUint32(0, true)];
  for (let i = 0; i < 26; i++) {
    const li = l[i]!;
    const ki = k[i]!;
    const novo = ((((li >>> 8) | (li << 24)) + ki) ^ i) >>> 0;
    l.push(novo);
    k.push((((ki << 3) | (ki >>> 29)) ^ novo) >>> 0);
  }
  return (cnpj) => {
    let x = metade(cnpj, 0);
    let y = metade(cnpj, 6);
    for (const chaveDaRodada of k) {
      x = ((((x >>> 8) | (x << 24)) + y) ^ chaveDaRodada) >>> 0;
      y = (((y << 3) | (y >>> 29)) ^ x) >>> 0;
    }
    return x;
  };
}

/** Seis posições do CNPJ (0-9, A-Z) em base 36: cabem em 32 bits. */
function metade(cnpj: string, inicio: number): number {
  let n = 0;
  for (let i = inicio; i < inicio + 6; i++) {
    const c = cnpj.charCodeAt(i);
    n = n * 36 + (c <= 57 ? c - 48 : c - 55);
  }
  return n;
}
