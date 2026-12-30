import { describe, expect, it } from "vitest";
import {
  bytesToUtf8,
  decryptSegment,
  deriveLeadKey,
  encryptSegment,
  utf8ToBytes,
} from "../src/crypto.js";

describe("crypto HKDF + AES-GCM", () => {
  it("roundtrip encrypt/decrypt", async () => {
    const secret = utf8ToBytes("segredo-mestre-32-bytes-minimo!!");
    const key = await deriveLeadKey(secret, "v1", "lead-abc", "completo");
    const plain = utf8ToBytes('{"segmento":"dados-sensiveis"}');
    const encrypted = await encryptSegment(key, plain);
    const decrypted = await decryptSegment(key, encrypted);
    expect(bytesToUtf8(decrypted)).toBe(bytesToUtf8(plain));
    expect(encrypted).not.toEqual(plain);
  });

  it("chaves diferentes para níveis distintos", async () => {
    const secret = utf8ToBytes("outro-segredo-com-tamanho-ok!!!!!");
    const k1 = await deriveLeadKey(secret, "v1", "lead-1", "essencial");
    const k2 = await deriveLeadKey(secret, "v1", "lead-1", "vertical");
    const data = utf8ToBytes("x");
    const blob = await encryptSegment(k1, data);
    await expect(decryptSegment(k2, blob)).rejects.toThrow();
  });
});