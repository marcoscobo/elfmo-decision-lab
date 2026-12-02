import assert from "node:assert/strict";
import test from "node:test";
import { exportGoldenHtmlReport, type GoldenReportRun } from "../src/lib/golden-report";
import type { GoldenBranchEvaluation, GoldenEvaluation } from "../src/lib/golden-evaluation-types";
import { addUsage, defaultInput, zeroUsage, type Branch, type GenerationAttempt, type Passage, type Usage } from "../src/lib/types";

const usage = (input: number, output: number): Usage => ({ input, output, cached: 0, cacheWrite: 0, calls: 1 });
const source: Passage = { id: "SYNTHETIC-1", documentId: "SYNTHETIC", filename: "synthetic.md", title: "Synthetic evidence", collection: "test", format: "md", page: 1, lineStart: 5, lineEnd: 8, part: 1, text: "The demonstration unit is blue and has an operating limit of 120.", score: 2, tokens: 30, sources: [{ sourcePath: "case_01/synthetic.md", lineStart: 5, lineEnd: 8 }, { sourcePath: "baseline/synthetic.md", lineStart: 10, lineEnd: 13 }] };
const rejected: Passage = { ...source, id: "REJECTED-CONTEXT", text: "The rejected candidate's unique source remains visible." };
function method(adaptive: boolean): Branch {
  const makeAttempt = (accepted: boolean): GenerationAttempt => ({ n: accepted ? 2 : 1, passages: accepted ? [source] : [rejected], contextTokens: accepted ? 300 : 100, candidate: { answer: accepted ? "It is blue [SYNTHETIC-1]." : "It is red [REJECTED-CONTEXT].", answered: true, citations: [accepted ? "SYNTHETIC-1" : "REJECTED-CONTEXT"] }, usage: usage(accepted ? 400 : 200, 30), costUsd: accepted ? 0.008 : 0.002, elapsedMs: 20, model: "fixture-answer-model", citationsValid: true, accepted, outcome: accepted ? "accepted" : "rejected", verification: adaptive ? { grounded: accepted ? 0.99 : 0.1, complete: 0.99, useful: 0.99, accepted, usage: usage(500, 0), costUsd: 0.00005, elapsedMs: 5, model: "fixture-decision-model", usageComplete: true } : null, usageComplete: true });
  const attempts = adaptive ? [makeAttempt(false), makeAttempt(true)] : [{ ...makeAttempt(true), contextTokens: 1000, costUsd: 0.02 }];
  return { outcome: "answer", answer: adaptive ? "It is blue [SYNTHETIC-1]." : "The unit is blue [SYNTHETIC-1].", passages: [source], contextTokens: adaptive ? 300 : 1000, generatorContextTokens: adaptive ? 400 : 1000, finalContextTokens: adaptive ? 300 : 1000, generatorCalled: true, generationUsage: addUsage(...attempts.map(item => item.usage)), decisionUsage: zeroUsage(), sufficiencyUsage: zeroUsage(), verificationUsage: zeroUsage(), generationCostUsd: adaptive ? 0.01 : 0.02, decisionCostUsd: 0, sufficiencyCostUsd: 0, verificationCostUsd: 0, totalCostUsd: adaptive ? 0.01 : 0.02, elapsedMs: 50, citationsValid: true, steps: [], attempts, stopReason: "sufficient", usageComplete: true, actualModel: "fixture-answer-model" };
}
function judgment(adaptive: boolean): GoldenBranchEvaluation {
  return { outcome: "pass", scores: { correct: 0.99, complete: 0.98, noContradiction: 0.99 }, accepted: true, usage: usage(adaptive ? 400 : 300, 10), costUsd: adaptive ? 0.002 : 0.001, elapsedMs: 10, model: "fixture-reference-judge", usageComplete: true };
}
function evaluation(id = "case-1"): GoldenEvaluation {
  const baseline = method(false), adaptive = method(true), first = judgment(false), second = judgment(true);
  return {
    dataset: { id: "synthetic-golden", name: "Synthetic golden dataset", revision: "golden-r1", sourceFile: "synthetic.csv", questionCount: 1 },
    question: { id, question: "What colour is the demonstration unit?", referenceAnswer: "The demonstration unit is blue." },
    comparison: { mode: "live", id: `comparison-${id}`, timestamp: "2026-12-02T10:00:00Z", input: { ...defaultInput, mode: "live", query: "What colour is the demonstration unit?" }, baseline, adaptive, retrieval: { contextTokens: 1000, totalMatches: 2, budgetLimited: false, revision: "rag-r3", searchMs: 1 }, contextSavedPercent: 60, costSavedPercent: 50, totalCostUsd: 0.03, pricingDate: "2026-12-02", protocol: "synthetic-verification", provider: "Synthetic provider transport", elapsedMs: 100 },
    evaluation: { baseline: first, adaptive: second, usage: addUsage(first.usage, second.usage), costUsd: 0.003, elapsedMs: 20, usageComplete: true },
    totalCostUsd: 0.033, usageComplete: true, qualityMatched: true, validatedContextSavedPercent: 60, validatedCostSavedPercent: 50,
  };
}
function run(results = [evaluation()]): GoldenReportRun {
  return { dataset: { ...evaluation().dataset, questionCount: results.length }, id: "golden-suite-1", startedAt: "2026-12-02T09:00:00Z", status: "complete", expectedQuestions: results.length, results };
}

test("golden report retains references, both grades and full original comparison evidence", () => {
  const html = exportGoldenHtmlReport(run(), { "comparison-case-1": "Human checked the synthetic reference." }, { generatedAt: "2026-12-02T11:00:00Z" });
  for (const value of ["Synthetic golden dataset", "synthetic-golden", "golden-r1", "synthetic.csv", "golden-suite-1", "case-1", "The demonstration unit is blue.", "The unit is blue [SYNTHETIC-1].", "It is blue [SYNTHETIC-1].", "It is red [REJECTED-CONTEXT].", "Correctness score", "Completeness score", "No-contradiction score", "fixture-reference-judge", "Human checked the synthetic reference.", "The rejected candidate&#39;s unique source remains visible.", source.text, "case_01/synthetic.md", "baseline/synthetic.md", "Lines 5–8", "All generation context tokens</dt><dd>400</dd>"]) assert.ok(html.includes(value), value);
  assert.ok(html.includes('href="#golden-case-1"'));
  assert.ok(html.includes('id="golden-case-1"'));
  assert.ok(html.includes('href="#question-1"'));
  assert.ok(html.includes('id="question-1"'));
  assert.ok(html.includes("does not supply a scoring rubric, expected source IDs or expected source pages"));
  assert.ok(html.includes("Reference agreement is an automated model judgment, not proven factual accuracy"));
  assert.ok(html.includes("Golden answers are not indexed, retrieved, or supplied to the answer generator"));
});

test("reference judging costs and tokens are separated from strategy saving percentages", () => {
  const html = exportGoldenHtmlReport(run());
  const overview = html.slice(html.indexOf('id="golden-overview"'), html.indexOf('<section id="overview">'));
  assert.ok(overview.includes("Recorded RAG strategy spend:</strong> $0.030000"));
  assert.ok(overview.includes("Recorded golden judging spend:</strong> $0.003000"));
  assert.ok(overview.includes("Recorded benchmark spend, including judging:</strong> $0.033000"));
  assert.ok(overview.includes("Golden judging total</th><td>2</td><td>700</td><td>20</td><td>0</td><td>0</td><td>$0.003000"));
  assert.ok(overview.includes("Quality-qualified RAG cost reduction · 1 pairs</span><strong>50.0%"));
  assert.ok(overview.includes("Quality-qualified context reduction · 1 pairs</span><strong>60.0%"));
  assert.ok(html.includes("Ungraded RAG strategy statistics"));
  assert.ok(html.includes("RAG strategy accounting (golden judging excluded)"));
  assert.ok(html.includes("Ungraded method cost reduction:"));
  assert.ok(html.includes("RAG strategy cost (judging excluded):"));
});

test("quality-qualified aggregates use weighted strategy totals and exclude failed reference pairs", () => {
  const first = evaluation("case-1"), second = evaluation("case-2"), failed = evaluation("case-3");
  second.comparison.baseline.totalCostUsd = 0.08; second.comparison.adaptive.totalCostUsd = 0.06;
  second.comparison.baseline.generatorContextTokens = 3000; second.comparison.adaptive.generatorContextTokens = 1000;
  second.validatedCostSavedPercent = 25; second.validatedContextSavedPercent = 200 / 3;
  failed.evaluation.adaptive = { ...judgment(true), outcome: "fail", accepted: false, scores: { correct: 0.1, complete: 0.2, noContradiction: 0.3 } };
  failed.qualityMatched = false; failed.validatedContextSavedPercent = 99; failed.validatedCostSavedPercent = 99;
  failed.comparison.baseline.totalCostUsd = 1; failed.comparison.adaptive.totalCostUsd = 0.01;
  const html = exportGoldenHtmlReport(run([first, second, failed]));
  const overview = html.slice(html.indexOf('id="golden-overview"'), html.indexOf('<section id="overview">'));
  assert.ok(overview.includes("Quality-qualified RAG cost reduction · 2 pairs</span><strong>30.0%"));
  assert.ok(overview.includes("Quality-qualified context reduction · 2 pairs</span><strong>65.0%"));
  assert.ok(overview.includes("Adaptive reference passes · recorded cases</span><strong>2 / 3"));
  assert.ok(overview.includes("Reference check failed"));
  assert.ok(!overview.includes("99.0%"), "stale failed-pair saving percentages must not be shown");
  assert.ok(overview.includes("Golden judge costs are excluded from strategy savings"));
});

test("abstentions, judge errors and incomplete usage cannot produce qualified saving claims", () => {
  const abstained = evaluation("abstention"), errored = evaluation("error");
  abstained.comparison.adaptive.outcome = "unverified";
  abstained.evaluation.adaptive = { ...judgment(true), outcome: "not_answered", scores: { correct: null, complete: null, noContradiction: null }, accepted: false, usage: zeroUsage(), costUsd: 0 };
  abstained.qualityMatched = false;
  errored.evaluation.adaptive = { ...judgment(true), outcome: "error", scores: { correct: null, complete: null, noContradiction: null }, accepted: false, usage: { ...zeroUsage(), calls: 1 }, usageComplete: false, error: "Provider refused the reference check." };
  errored.evaluation.usageComplete = false; errored.usageComplete = false; errored.qualityMatched = false;
  const html = exportGoldenHtmlReport(run([abstained, errored]));
  const overview = html.slice(html.indexOf('id="golden-overview"'), html.indexOf('<section id="overview">'));
  assert.ok(overview.includes("Quality-qualified RAG cost reduction · 0 pairs</span><strong>Not comparable"));
  assert.ok(overview.includes("Some API usage is incomplete"));
  assert.ok(overview.includes("No published answer")); assert.ok(overview.includes("Reference judge error"));
  assert.ok(html.includes("Not reported")); assert.ok(html.includes("Provider refused the reference check."));
});

test("different dataset revisions remain auditable but are excluded from qualified aggregates", () => {
  const value = run(); value.results[0].dataset = { ...value.results[0].dataset, revision: "another-revision" };
  const html = exportGoldenHtmlReport(value);
  const overview = html.slice(html.indexOf('id="golden-overview"'), html.indexOf('<section id="overview">'));
  assert.ok(overview.includes("Quality-qualified context reduction · 0 pairs"));
  assert.ok(html.includes("different dataset ID or revision"));
  assert.ok(html.includes("another-revision"));
});

test("empty cancelled or failed suites preserve status and missing-results caveats without fabricating data", () => {
  for (const status of ["cancelled", "failed"] as const) {
    const empty = { ...run([]), status, expectedQuestions: 59, dataset: { ...run().dataset, questionCount: 59 }, input: { ...defaultInput, mode: "live" as const }, error: "The interrupted request has no recorded response." };
    const html = exportGoldenHtmlReport(empty);
    assert.ok(html.includes("Partial golden evaluation: 0 recorded comparisons / 59 expected questions"));
    assert.ok(html.includes(`<dt>Suite status</dt><dd>${status}</dd>`));
    assert.ok(html.includes("No golden case results were received"));
    assert.ok(html.includes("Requested suite settings"));
    assert.ok(html.includes("<dt>Answer model</dt><dd>gpt-6-sol</dd>"));
    assert.ok(html.includes("Missing results and in-flight costs are not reconstructed"));
    assert.ok(!html.includes("0.0%"));
    assert.match(html, /^<!doctype html>\n<html lang="en">/);
  }
});

test("references, metadata and errors are escaped and unrelated credentials are not serialized", () => {
  const payload = `</title></style></script><img src="https://attacker.invalid/steal" onerror='alert(1)'>&`;
  const value = run();
  value.dataset.name = payload; value.dataset.sourceFile = payload;
  value.results[0].question.question = payload; value.results[0].question.referenceAnswer = payload;
  value.results[0].question.id = payload; value.results[0].evaluation.adaptive.error = payload;
  Object.assign(value, { apiKey: "sk-secret-never-export" });
  Object.assign(value.results[0].question, { apiKey: "sk-secret-in-reference-object" });
  Object.assign(value.results[0].evaluation, { authorization: "Bearer another-secret" });
  const html = exportGoldenHtmlReport(value, {}, { generatedAt: payload, title: payload });
  assert.ok(html.includes("&lt;/script&gt;&lt;img src=&quot;https://attacker.invalid/steal&quot; onerror=&#39;alert(1)&#39;&gt;&amp;"));
  assert.ok(!html.includes(payload)); assert.ok(!html.includes("sk-secret")); assert.ok(!html.includes("another-secret"));
  assert.doesNotMatch(html, /<script\b|<img\b|<iframe\b|<link\b|<form\b/i);
  assert.ok(html.includes("default-src 'none'"));
  assert.equal((html.match(/<style>/g) ?? []).length, 1); assert.equal((html.match(/<\/style>/g) ?? []).length, 1);
  assert.ok(html.includes("@media print"));
});
