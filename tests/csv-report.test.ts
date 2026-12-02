import assert from "node:assert/strict";
import test from "node:test";
import { exportCsvReport, exportGoldenCsvReport } from "../src/lib/csv-report";
import type { GoldenEvaluation, GoldenBranchEvaluation } from "../src/lib/golden-evaluation-types";
import type { GoldenReportRun } from "../src/lib/golden-report";
import { addUsage, defaultInput, zeroUsage, type Branch, type Comparison, type Passage, type Usage } from "../src/lib/types";

const usage = (input: number, output: number): Usage => ({ calls: 1, input, output, cached: 3, cacheWrite: 2 });
const chunk = (id: string, text: string): Passage => ({ id, documentId: "synthetic", filename: "manual.md", sourcePath: "demo/manual.md", format: "md", title: "Synthetic manual", collection: "test", page: 1, lineStart: 2, lineEnd: 4, part: 1, tokens: 10, score: 1, text });
const first = chunk("FIRST", 'First chunk, including "quoted" terms; and a newline.\nSecond line: blue unit.'), second = chunk("SECOND", "The demonstration unit has a limit of 120."), gateOnly = chunk("GATE", "This fragment appeared only in a failed evidence gate.");
function method(adaptive: boolean): Branch {
  const generationUsage = usage(100, 20), sufficiencyUsage = adaptive ? usage(25, 0) : zeroUsage(), verificationUsage = adaptive ? usage(75, 0) : zeroUsage();
  const attempt = { n: 1, passages: [first], contextTokens: 10, candidate: { answer: "A rejected answer", answered: true, citations: [first.id] }, usage: generationUsage, costUsd: 0.01, elapsedMs: 1, model: "synthetic-model", citationsValid: true, accepted: false, outcome: "rejected" as const, verification: adaptive ? { grounded: 0.1, complete: 0.9, useful: 0.9, accepted: false, usage: verificationUsage, costUsd: 0.003, elapsedMs: 1, model: "synthetic-judge", usageComplete: true } : null, usageComplete: true };
  return { outcome: "answer", answer: adaptive ? 'Adaptive answer, with "quotes".\nA second line.' : "Large answer", passages: [second], contextTokens: 30, generatorContextTokens: adaptive ? 40 : 100, finalContextTokens: 30, generatorCalled: true,
    generationUsage, decisionUsage: addUsage(sufficiencyUsage, verificationUsage), sufficiencyUsage, verificationUsage,
    generationCostUsd: 0.01, decisionCostUsd: adaptive ? 0.005 : 0, sufficiencyCostUsd: adaptive ? 0.002 : 0, verificationCostUsd: adaptive ? 0.003 : 0, totalCostUsd: adaptive ? 0.015 : 0.01, elapsedMs: 1, citationsValid: true,
    steps: adaptive ? [{ n: 1, passages: [gateOnly], contextTokens: 10, sufficient: 0.2, relevant: 0.8, accepted: false, usage: sufficiencyUsage, costUsd: 0.002, elapsedMs: 1, model: "synthetic-judge", usageComplete: true }] : [],
    attempts: adaptive ? [attempt, { ...attempt, n: 2, passages: [second], contextTokens: 30, accepted: true, outcome: "accepted", candidate: { answer: "Accepted answer", answered: true, citations: [second.id] } }] : [{ ...attempt, passages: [first, second], accepted: true, outcome: "accepted", verification: null }],
    stopReason: "sufficient", usageComplete: true, actualModel: "synthetic-model" };
}
function comparison(id = "comparison-1"): Comparison {
  return { mode: "live", id, timestamp: "2026-12-02T10:00:00Z", input: { ...defaultInput, mode: "live", query: 'Which colour, "blue" or red?\nExplain.' }, baseline: method(false), adaptive: method(true), retrieval: { contextTokens: 100, totalMatches: 2, budgetLimited: false, revision: "synthetic-r1", searchMs: 1 }, contextSavedPercent: 60, costSavedPercent: -50, totalCostUsd: 0.025, pricingDate: "2026-12-02", protocol: "synthetic-protocol", provider: "synthetic-provider", elapsedMs: 1 };
}
function judge(): GoldenBranchEvaluation { return { outcome: "pass", scores: { correct: 0.99, complete: 0.98, noContradiction: 0.97 }, accepted: true, usage: usage(50, 0), costUsd: 0.005, elapsedMs: 1, model: "synthetic-reference-judge", usageComplete: true }; }
function goldenRun(): GoldenReportRun {
  const dataset = { id: "synthetic", name: "Synthetic golden dataset", revision: "golden-r1", sourceFile: "synthetic.csv", questionCount: 3 };
  const result: GoldenEvaluation = { dataset, question: { id: "question-1", question: comparison().input.query, referenceAnswer: "It is blue." }, comparison: comparison(), evaluation: { baseline: judge(), adaptive: judge(), usage: addUsage(judge().usage, judge().usage), costUsd: 0.01, elapsedMs: 1, usageComplete: true }, totalCostUsd: 0.035, usageComplete: true, qualityMatched: true, validatedContextSavedPercent: 60, validatedCostSavedPercent: -50 };
  return { dataset, id: "golden-suite", status: "cancelled", startedAt: "2026-12-02T09:00:00Z", expectedQuestions: 3, results: [result], error: "Cancelled after one question." };
}

// Parse quoted multiline fields so tests assert logical records, not physical lines.
function parse(csv: string): { headers: string[]; rows: Record<string, string>[] } {
  const records: string[][] = [], row: string[] = []; let value = "", quoted = false;
  const source = csv.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { value += '"'; index++; } else quoted = !quoted;
    } else if (character === "," && !quoted) { row.push(value); value = ""; }
    else if (character === "\r" && source[index + 1] === "\n" && !quoted) { row.push(value); records.push([...row]); row.length = 0; value = ""; index++; }
    else value += character;
  }
  assert.equal(quoted, false, "all CSV quotes balanced");
  const [headers, ...data] = records;
  return { headers, rows: data.map(values => { assert.equal(values.length, headers.length); return Object.fromEntries(headers.map((header, index) => [header, values[index]])); }) };
}

test("CSV has one record per question with both answers and lossless multiline full chunks in its final column", () => {
  const firstResult = comparison(), secondResult = comparison("comparison-2");
  const csv = exportCsvReport([firstResult, secondResult]);
  assert.ok(csv.startsWith("\uFEFF"), "Excel-compatible UTF-8 BOM");
  const { headers, rows } = parse(csv);
  assert.equal(rows.length, 2);
  assert.equal(headers.at(-1), "chunks_used");
  assert.equal(rows[0].question, firstResult.input.query);
  assert.equal(rows[0].large_rag_answer, firstResult.baseline.answer);
  assert.equal(rows[0].adaptive_rag_answer, firstResult.adaptive.answer);
  for (const text of [first.text, second.text, gateOnly.text, "Fixed large RAG", "Adaptive RAG", "generation attempt 1 (N=1, rejected)", "generation attempt 2 (N=2, accepted)", "answer verification 1", "sufficiency check 1", "demo/manual.md", "lines 2–4"]) assert.ok(rows[0].chunks_used.includes(text), text);
  assert.ok(rows[0].chunks_used.includes(";\n\n[Adaptive RAG"), "chunk entries are separated by semicolons within the final cell");
  assert.equal((rows[0].chunks_used.match(/First chunk/g) ?? []).length, 2, "one full chunk per method, with repeated usage attribution retained");
});

test("CSV keeps all three stage ledgers, partial usage and cancellation without inventing missing questions", () => {
  const result = comparison(); result.adaptive.usageComplete = false; result.adaptive.error = "Usage missing after interruption.";
  const { rows } = parse(exportCsvReport([result], { [result.id]: "Reviewed" }, { suiteId: "suite", status: "cancelled", expectedQuestions: 5 }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].suite_status, "cancelled"); assert.equal(rows[0].expected_questions, "5"); assert.equal(rows[0].received_questions, "1");
  assert.equal(rows[0].adaptive_rag_generation_input_tokens, "100"); assert.equal(rows[0].adaptive_rag_sufficiency_input_tokens, "25"); assert.equal(rows[0].adaptive_rag_verification_input_tokens, "75");
  assert.equal(rows[0].adaptive_rag_total_input_tokens, "200"); assert.equal(rows[0].adaptive_rag_total_output_tokens, "20");
  assert.equal(rows[0].adaptive_rag_total_cache_read_tokens, "9"); assert.equal(rows[0].adaptive_rag_total_recorded_cost_usd, "0.015");
  assert.equal(rows[0].adaptive_rag_all_generation_context_tokens, "40"); assert.equal(rows[0].adaptive_rag_final_answer_context_tokens, "30");
  assert.equal(rows[0].rag_usage_complete, "false"); assert.equal(rows[0].human_review, "Reviewed");
  assert.equal(rows[0].ungraded_context_saved_percent, ""); assert.equal(rows[0].ungraded_rag_cost_saved_percent, "");
});

test("CSV protects text formulas, keeps numeric negatives numeric, and exports only known fields", () => {
  const result = comparison(); result.input.query = "  =HYPERLINK(\"https://example.invalid\")"; result.baseline.answer = "+SUM(1,2)"; result.adaptive.answer = "\t@SUM(1,2)";
  Object.assign(result, { apiKey: "secret-not-exported", authorization: "secret-header" });
  Object.assign(result.input, { apiKey: "secret-in-input" });
  const csv = exportCsvReport([result]), { rows } = parse(csv);
  assert.equal(rows[0].question, `'${result.input.query}`); assert.equal(rows[0].large_rag_answer, `'+SUM(1,2)`); assert.equal(rows[0].adaptive_rag_answer, `'\t@SUM(1,2)`);
  assert.equal(rows[0].ungraded_rag_cost_saved_percent, "-50"); assert.doesNotMatch(csv, /secret-not-exported|secret-header|secret-in-input/);
});

test("golden CSV separates reference judging and qualifies savings only when both answers pass with complete usage", () => {
  const run = goldenRun(), { rows, headers } = parse(exportGoldenCsvReport(run));
  assert.equal(rows.length, 1); assert.equal(headers.at(-1), "chunks_used");
  assert.equal(rows[0].suite_status, "cancelled"); assert.equal(rows[0].expected_questions, "3");
  assert.equal(rows[0].reference_answer, "It is blue."); assert.equal(rows[0].large_rag_reference_outcome, "pass");
  assert.equal(rows[0].adaptive_rag_reference_completeness, "0.98");
  assert.equal(rows[0].golden_judging_total_input_tokens, "100"); assert.equal(rows[0].golden_judging_total_recorded_cost_usd, "0.01");
  assert.equal(rows[0].rag_recorded_cost_usd, "0.025"); assert.equal(rows[0].benchmark_recorded_cost_usd_including_judging, "0.035");
  assert.equal(rows[0].quality_qualified_context_saved_percent, "60");
  run.results[0].evaluation.adaptive = { ...judge(), outcome: "error", accepted: false, usageComplete: false, scores: { correct: null, complete: null, noContradiction: null } };
  const incomplete = parse(exportGoldenCsvReport(run)).rows[0];
  assert.equal(incomplete.adaptive_rag_reference_correctness, ""); assert.equal(incomplete.quality_matched_with_complete_usage, "false");
  assert.equal(incomplete.quality_qualified_context_saved_percent, ""); assert.equal(incomplete.quality_qualified_rag_cost_saved_percent, "");
  run.results[0].evaluation.adaptive = judge(); run.results[0].dataset = { ...run.dataset, revision: "other-revision" };
  assert.equal(parse(exportGoldenCsvReport(run)).rows[0].quality_matched_with_complete_usage, "false");
});

test("empty CSV exports only column headers and does not fabricate a question or zero-cost result", () => {
  assert.equal(parse(exportCsvReport([])).rows.length, 0);
  const run = goldenRun(); run.results = [];
  const { rows, headers } = parse(exportGoldenCsvReport(run));
  assert.equal(rows.length, 0); assert.equal(headers.at(-1), "chunks_used");
});
