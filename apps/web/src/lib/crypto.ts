import {
  deriveLeadKey,
  decryptSegment,
  encryptSegment,
  utf8ToBytes,
  bytesToUtf8,
  type Nivel,
} from "@infotech/core";

export { deriveLeadKey, decryptSegment, encryptSegment, utf8ToBytes, bytesToUtf8 };

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Demo no navegador: importa chave raw (base64) exportada pela API de compras. */
export async function importLeadKeyFromB64(keyB64: string): Promise<CryptoKey> {
  const raw = new Uint8Array(b64ToBytes(keyB64));
  const keyMaterial = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function demoDecryptDelivery(
  keyB64: string,
  ciphertext: Uint8Array,
): Promise<string> {
  const key = await importLeadKeyFromB64(keyB64);
  const plain = await decryptSegment(key, ciphertext);
  return bytesToUtf8(plain);
}

/** Gera secret de desenvolvimento igual ao fallback da API (sha256 dev-secret-{versão}). */
export async function devVersionSecret(version: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`dev-secret-${version}`),
  );
  return new Uint8Array(digest);
}

export async function deriveDevLeadKey(
  version: string,
  leadId: string,
  nivel: Nivel,
): Promise<CryptoKey> {
  const secret = await devVersionSecret(version);
  return deriveLeadKey(secret, version, leadId, nivel);
}