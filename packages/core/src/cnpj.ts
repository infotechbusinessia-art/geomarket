const CNPJ_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const ALPHABET_MAP: Record<string, number> = Object.fromEntries(
  [...CNPJ_ALPHABET].map((char) => [char, char.charCodeAt(0) - 48]),
);

const WEIGHTS_FIRST = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const WEIGHTS_SECOND = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

export function cleanCnpj(cnpj: string): string {
  return cnpj.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function validateCnpjFormat(clean: string): boolean {
  if (clean.length !== 14) {
    return false;
  }
  for (const char of clean.slice(0, 12)) {
    if (!(char in ALPHABET_MAP)) {
      return false;
    }
  }
  return /^\d{2}$/.test(clean.slice(12));
}

/**
 * Calcula dígito verificador (position 1 = primeiro DV, 2 = segundo DV).
 */
export function calculateDv(cnpjBase: string, position: 1 | 2): number {
  const weights = position === 1 ? WEIGHTS_FIRST : WEIGHTS_SECOND;
  let sumProducts = 0;
  for (let i = 0; i < weights.length; i++) {
    const char = cnpjBase[i];
    const value = ALPHABET_MAP[char];
    if (value === undefined) {
      throw new Error(`Caractere inválido no CNPJ: ${char}`);
    }
    sumProducts += value * weights[i]!;
  }
  const remainder = sumProducts % 11;
  return remainder === 0 || remainder === 1 ? 0 : 11 - remainder;
}

function validateCheckDigits(clean: string): boolean {
  const base = clean.slice(0, 12);
  const first = calculateDv(base, 1);
  if (clean[12] !== String(first)) {
    return false;
  }
  const second = calculateDv(base + String(first), 2);
  return clean[13] === String(second);
}

export function validateCnpj(cnpj: string, strict = true): boolean {
  const clean = cleanCnpj(cnpj);
  if (!validateCnpjFormat(clean)) {
    return false;
  }
  if (strict && !validateCheckDigits(clean)) {
    return false;
  }
  return true;
}