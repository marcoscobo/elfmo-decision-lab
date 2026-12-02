import assert from "node:assert/strict";
import test from "node:test";
import { formatPassage, passageForQuery } from "../src/lib/rag";
import { sourceLocation } from "../src/lib/source";
import type { Passage } from "../src/lib/types";

const shared: Passage = {
  id: "shared-deck-geometry", documentId: "case01-deck", filename: "Siemens/cases/case_01/input_deck.bdf",
  sourcePath: "Siemens/cases/case_01/input_deck.bdf", title: "Input deck", page: 1, part: 1,
  text: "GRID 1001 0 1.0 2.0 3.0", collection: "test", format: "bdf", lineStart: 101, lineEnd: 120,
  score: 2, tokens: 24,
  sources: [
    { documentId: "case01-deck", filename: "input_deck.bdf", sourcePath: "Siemens/cases/case_01/input_deck.bdf", format: "bdf", page: 1, lineStart: 101, lineEnd: 120 },
    { documentId: "case02-deck", filename: "input_deck.bdf", sourcePath: "Siemens/cases/case_02/input_deck.bdf", format: "bdf", page: 1, lineStart: 141, lineEnd: 160 },
    { documentId: "case18-deck", filename: "input_deck.bdf", sourcePath: "Siemens/cases/case_18/input_deck.bdf", format: "bdf", page: 1, lineStart: 181, lineEnd: 200 },
  ],
};

test("shared geometry hydrates the requested real case source without changing evidence or mutating the index", () => {
  for (const query of ["What geometry is used in case 02?", "Check CASE_2 geometry", "Compare the case-02 GRID cards"]) {
    const selected = passageForQuery(shared, query)!;
    assert.equal(selected.documentId, "case02-deck");
    assert.equal(selected.filename, "Siemens/cases/case_02/input_deck.bdf");
    assert.equal(selected.sourcePath, selected.filename);
    assert.equal(selected.lineStart, 141);
    assert.equal(selected.lineEnd, 160);
    assert.equal(selected.id, shared.id);
    assert.equal(selected.text, shared.text);
    assert.deepEqual(selected.sources, shared.sources);
    assert.equal(shared.documentId, "case01-deck");
    assert.equal(shared.lineStart, 101);
  }
});

test("case-specific queries exclude a different case even if its evidence shares generic keywords", () => {
  assert.equal(passageForQuery(shared, "What is the GRID geometry in case 32?"), null);
  const unique = { ...shared, sources: undefined };
  assert.equal(passageForQuery(unique, "What changed in case 18?"), null);
  assert.equal(passageForQuery(unique, "What is the GRID geometry in case 01?"), unique);
  assert.equal(passageForQuery(unique, "What is the GRID geometry?"), unique);
});

test("case filtering retains shared baseline evidence and can select any named case from a comparison", () => {
  const baseline = { ...shared, documentId: "baseline", filename: "Siemens/baseline/input_deck.bdf", sourcePath: "Siemens/baseline/input_deck.bdf", sources: undefined };
  assert.equal(passageForQuery(baseline, "Compare case 02 to the baseline"), baseline);
  const selected = passageForQuery(shared, "Compare case 18 and case 32")!;
  assert.equal(selected.sourcePath, "Siemens/cases/case_18/input_deck.bdf");
  assert.equal(selected.lineStart, 181);
});

test("text evidence uses the selected source's line locator and preserves original PDF page labels", () => {
  const selected = passageForQuery(shared, "Explain case 2 geometry")!;
  assert.equal(formatPassage(selected), `[shared-deck-geometry] Siemens/cases/case_02/input_deck.bdf | Lines 141–160\n${shared.text}`);
  assert.equal(sourceLocation({ format: "json", lineStart: 8 }), "Lines 8–8");
  assert.equal(sourceLocation({ format: "f06" }), "F06");
  assert.equal(sourceLocation({ format: "md", lineStart: 1, lineEnd: 10 }), "Lines 1–10");
  assert.equal(sourceLocation({ format: "pdf", page: 17 }), "PDF page 17");
  assert.equal(sourceLocation({ page: 4 }), "PDF page 4");
  assert.equal(formatPassage({ id: "PDF-p4", filename: "manual.pdf", page: 4, text: "Ready is blue." }), "[PDF-p4] manual.pdf | PDF page 4\nReady is blue.");
});
