import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { sealCorpus, openCorpus } from "../src/lib/corpus";

test("encrypted corpus round-trips and does not contain plaintext", () => {
  const key = randomBytes(32), raw = Buffer.from("Private document contents are only decoded on the server.");
  const sealed = sealCorpus(raw, key);
  assert.equal(sealed.includes(raw), false);
  assert.deepEqual(openCorpus(sealed, key.toString("hex"), true), raw);
});
test("wrong or missing keys never unlock an encrypted corpus", () => {
  const sealed = sealCorpus(Buffer.from("private"), randomBytes(32));
  assert.throws(() => openCorpus(sealed, randomBytes(32).toString("hex"), true));
  assert.throws(() => openCorpus(sealed, undefined, true));
});
test("tampering with ciphertext or its authentication tag fails closed", () => {
  const key = randomBytes(32), sealed = sealCorpus(Buffer.from("private"), key);
  for (const offset of [17, sealed.length - 1]) {
    const changed = Buffer.from(sealed); changed[offset] ^= 1;
    assert.throws(() => openCorpus(changed, key.toString("hex"), true));
  }
});
test("plaintext is allowed locally and explicitly rejected for hosted use", () => {
  const raw = Buffer.from("local corpus");
  assert.deepEqual(openCorpus(raw), raw);
  assert.throws(() => openCorpus(raw, undefined, true), /ENCRYPTED_CORPUS_REQUIRED/);
});
