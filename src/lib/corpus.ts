import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
const MAGIC = Buffer.from("ERAG1");
export function sealCorpus(raw: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw Error("INVALID_CORPUS_KEY");
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(raw), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}
export function openCorpus(raw: Buffer, keyHex?: string, requireEncrypted = false): Buffer {
  if (raw.subarray(0, 5).equals(MAGIC)) {
    if (!keyHex || !/^[a-f0-9]{64}$/i.test(keyHex) || raw.length < 34) throw Error("INVALID_CORPUS_KEY");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), raw.subarray(5, 17));
    decipher.setAuthTag(raw.subarray(17, 33));
    return Buffer.concat([decipher.update(raw.subarray(33)), decipher.final()]);
  }
  if (requireEncrypted || keyHex) throw Error("ENCRYPTED_CORPUS_REQUIRED");
  return raw;
}
