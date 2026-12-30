import type { Nivel } from "./types.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

async function importRawKey(secret: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", toArrayBuffer(secret), "HKDF", false, [
    "deriveKey",
  ]);
}

/**
 * K = HKDF-SHA256(secret, salt = version, info = `${leadId}|${nivel}`)
 */
export async function deriveLeadKey(
  secret: Uint8Array,
  version: string,
  leadId: string,
  nivel: Nivel,
): Promise<CryptoKey> {
  const baseKey = await importRawKey(secret);
  const info = encoder.encode(`${leadId}|${nivel}`);
  const salt = encoder.encode(version);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Payload binário: IV (12) || ciphertext (inclui tag GCM). */
export async function encryptSegment(
  key: CryptoKey,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(plaintext),
    ),
  );
  const out = new Uint8Array(iv.length + ciphertext.length);
  out.set(iv, 0);
  out.set(ciphertext, iv.length);
  return out;
}

export async function decryptSegment(
  key: CryptoKey,
  payload: Uint8Array,
): Promise<Uint8Array> {
  if (payload.length < 13) {
    throw new Error("Payload criptografado inválido");
  }
  const iv = payload.slice(0, 12);
  const ciphertext = payload.slice(12);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext),
  );
  return new Uint8Array(plain);
}

export function utf8ToBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}