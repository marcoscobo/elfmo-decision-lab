import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { sealCorpus } from "../src/lib/corpus";
import { manifestFromArchive, parseGoldenArchive } from "../src/lib/golden";

function fixture() {
  return { version: 1, revision: "synthetic-revision", builtAt: "2026-12-02T12:00:00Z", datasets: [{ id: "synthetic", name: "Synthetic evaluation", revision: "dataset-revision", sourceFile: "Goldens/synthetic.csv", questionCount: 1, questions: [{ id: "q1", question: "What is the test colour?", referenceAnswer: "Private synthetic reference: blue." }] }] };
}
const encode = (value: unknown) => gzipSync(JSON.stringify(value));

test("golden catalog exposes selected questions and provenance but never expected answers", () => {
  const parsed = parseGoldenArchive(encode(fixture()));
  const manifest = manifestFromArchive(parsed);
  assert.equal(manifest.datasets[0].questions[0].question, "What is the test colour?");
  assert.equal(manifest.datasets[0].revision, "dataset-revision");
  assert.equal(manifest.datasets[0].questionCount, 1);
  assert.doesNotMatch(JSON.stringify(manifest), /referenceAnswer|Private synthetic reference/);
  manifest.datasets[0].questions[0].question = "Changed client description";
  assert.equal(parsed.datasets[0].questions[0].question, "What is the test colour?");
});

test("hosted golden archive requires authenticated encryption with the matching corpus key", () => {
  const key = randomBytes(32), raw = encode(fixture()), sealed = sealCorpus(raw, key);
  assert.equal(parseGoldenArchive(sealed, key.toString("hex"), true).datasets.length, 1);
  assert.throws(() => parseGoldenArchive(raw, undefined, true), /ENCRYPTED_CORPUS_REQUIRED/);
  assert.throws(() => parseGoldenArchive(sealed, randomBytes(32).toString("hex"), true));
  assert.throws(() => parseGoldenArchive(sealed, undefined, true));
  assert.equal(sealed.includes(Buffer.from("Private synthetic reference")), false);
});

test("malformed golden questions, duplicate identifiers and inconsistent counts fail closed", () => {
  const invalid = fixture(); invalid.datasets[0].questionCount = 2;
  assert.throws(() => parseGoldenArchive(encode(invalid)));
  const duplicate = fixture(); duplicate.datasets.push(duplicate.datasets[0]);
  assert.throws(() => parseGoldenArchive(encode(duplicate)));
  const duplicateQuestion = fixture(); duplicateQuestion.datasets[0].questions.push(duplicateQuestion.datasets[0].questions[0]); duplicateQuestion.datasets[0].questionCount = 2;
  assert.throws(() => parseGoldenArchive(encode(duplicateQuestion)));
  const missingReference = fixture(); delete (missingReference.datasets[0].questions[0] as { referenceAnswer?: string }).referenceAnswer;
  assert.throws(() => parseGoldenArchive(encode(missingReference)));
});

test("no dedicated golden folder is represented honestly by an empty catalog", () => {
  const manifest = manifestFromArchive(parseGoldenArchive(encode({ ...fixture(), datasets: [] })));
  assert.equal(manifest.datasets.length, 0);
});
