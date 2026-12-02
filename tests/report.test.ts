import assert from "node:assert/strict";
import test from "node:test";
import { exportHtmlReport } from "../src/lib/report";
import { providerConfigs } from "../src/lib/models";
import { addUsage, defaultInput, zeroUsage, type AnswerVerification, type Branch, type Comparison, type GenerationAttempt, type Passage, type Step, type Usage } from "../src/lib/types";

const usage = (input: number, output = 0, cached = 0, cacheWrite = 0): Usage => ({ input, output, cached, cacheWrite, calls: 1 });
const chunk = (id: string, text = `Full evidence content for ${id}.`): Passage => ({ id, documentId: "manual", filename: "manual.pdf", title: "Operating instructions", collection: "test", page: 4, part: 1, text, score: 2, tokens: 80 });
const first = chunk("FIRST", "Rejected attempt's unique evidence is retained in full.");
const second = chunk("SECOND", "Accepted answer's evidence, including the exact operating limit of 120.");
const gateOnly = chunk("GATE-ONLY", "This chunk appeared only in a failed context sufficiency check.");
const check = (n: number, passages: Passage[], input: number, costUsd: number, accepted: boolean): Step => ({ n, passages, contextTokens: n === 1 ? 100 : 300, sufficient: accepted ? 0.99 : 0.1, relevant: 0.99, accepted, usage: usage(input), costUsd, elapsedMs: 2, model: "decision-test", usageComplete: true });
const verification = (input: number, costUsd: number, accepted: boolean): AnswerVerification => ({ grounded: accepted ? 0.99 : 0.2, complete: 0.99, useful: 0.99, accepted, usage: usage(input), costUsd, elapsedMs: 3, model: "decision-test", usageComplete: true });
function attempt(patch: Partial<GenerationAttempt> = {}): GenerationAttempt {
  return { n: 1, passages: [first], contextTokens: 100, candidate: { answer: "Incorrect candidate, later rejected [FIRST].", answered: true, citations: ["FIRST"] }, usage: usage(200, 30), costUsd: 0.0007, elapsedMs: 4, model: "generation-test", citationsValid: true, accepted: false, outcome: "rejected", verification: verification(500, 0.00005, false), usageComplete: true, ...patch };
}
function branch(adaptive: boolean): Branch {
  const attempts = adaptive ? [attempt(), attempt({ n: 2, passages: [first, second], contextTokens: 300, candidate: { answer: "The operating limit is 120 [SECOND].", answered: true, citations: ["SECOND"] }, usage: usage(400, 40), costUsd: 0.0011, accepted: true, outcome: "accepted", verification: verification(600, 0.00006, true) })] : [attempt({ n: 8, passages: [first, second], contextTokens: 900, candidate: { answer: "The limit is 120 [SECOND].", answered: true, citations: ["SECOND"] }, usage: usage(1000, 80, 80, 20), costUsd: 0.0028, accepted: true, outcome: "accepted", verification: null })];
  const steps = adaptive ? [check(1, [first], 100, 0.00001, true), check(2, [first, second], 200, 0.00002, true)] : [];
  const generationUsage = addUsage(...attempts.map(item => item.usage));
  const sufficiencyUsage = addUsage(...steps.map(item => item.usage));
  const verificationUsage = addUsage(...attempts.flatMap(item => item.verification ? [item.verification.usage] : []));
  const generationCostUsd = attempts.reduce((total, item) => total + item.costUsd, 0);
  const sufficiencyCostUsd = steps.reduce((total, item) => total + item.costUsd, 0);
  const verificationCostUsd = attempts.reduce((total, item) => total + (item.verification?.costUsd ?? 0), 0);
  return { outcome: "answer", answer: adaptive ? "The operating limit is 120 [SECOND]." : "The limit is 120 [SECOND].", passages: [first, second], contextTokens: adaptive ? 300 : 900, generatorContextTokens: adaptive ? 400 : 900, finalContextTokens: adaptive ? 300 : 900, generatorCalled: true, generationUsage, decisionUsage: addUsage(sufficiencyUsage, verificationUsage), sufficiencyUsage, verificationUsage, generationCostUsd, decisionCostUsd: sufficiencyCostUsd + verificationCostUsd, sufficiencyCostUsd, verificationCostUsd, totalCostUsd: generationCostUsd + sufficiencyCostUsd + verificationCostUsd, elapsedMs: 100, citationsValid: true, steps, attempts, stopReason: "sufficient", usageComplete: true, actualModel: "generation-test" };
}
function comparison(patch: Partial<Comparison> = {}): Comparison {
  const baseline = branch(false), adaptive = branch(true);
  return { mode: "live", id: "run-1", timestamp: "2026-12-02T10:00:00.000Z", input: { ...defaultInput, mode: "live", query: "What is the operating limit?", maxN: 8 }, baseline, adaptive, retrieval: { contextTokens: 900, totalMatches: 8, budgetLimited: false, revision: "fixture-index-r3", searchMs: 1 }, contextSavedPercent: 100 * (900 - 400) / 900, costSavedPercent: 100 * (baseline.totalCostUsd - adaptive.totalCostUsd) / baseline.totalCostUsd, totalCostUsd: baseline.totalCostUsd + adaptive.totalCostUsd, pricingDate: "2026-12-01", protocol: "adaptive-rag-verification-test", provider: "Mock provider", elapsedMs: 200, ...patch };
}

test("standalone report retains both answers, rejected attempts, exact contexts and source contents", () => {
  const result = comparison();
  result.adaptive.steps.unshift(check(1, [gateOnly], 40, 0.000004, false));
  result.adaptive.steps[0].sufficient = null;
  result.adaptive.steps[0].error = "DECISION_REFUSED";
  result.adaptive.steps[0].usageComplete = false;
  const html = exportHtmlReport([result], { "run-1": "Reviewed: accepted answer matches its cited operating limit." }, { generatedAt: "2026-12-02T11:00:00Z", suiteId: "suite-7", expectedQuestions: 1, completedQuestions: 1, status: "complete", startedAt: "2026-12-02T09:00:00Z" });
  for (const text of ["What is the operating limit?", "The limit is 120 [SECOND].", "The operating limit is 120 [SECOND].", "Incorrect candidate, later rejected [FIRST].", "Rejected attempt&#39;s unique evidence is retained in full.", "Accepted answer&#39;s evidence, including the exact operating limit of 120.", gateOnly.text, "DECISION_REFUSED", "Generation attempt 1 · N=1 · rejected", "Generation attempt 2 · N=2 · accepted", "Grounded probability", "0.200", "Context check 1", "fixture-index-r3", "adaptive-rag-verification-test", "Reviewed: accepted answer matches", "suite-7", "Started 2026-12-02T09:00:00Z", "Suite status: complete."]) assert.ok(html.includes(text), text);
  assert.match(html, /href="#q1-adaptive-chunk-3"/);
  assert.match(html, /id="q1-adaptive-chunk-3"/);
  assert.ok(html.includes("Final answer context tokens</dt><dd>300</dd>"));
  assert.ok(html.includes("All generation context tokens</dt><dd>400</dd>"));
  assert.ok(html.includes("All verification context tokens</dt><dd>400</dd>"));
  assert.ok(html.includes("80 estimated passage tokens"));
  assert.ok(html.includes("Estimated passage tokens</dt><dd>80</dd>"));
  assert.ok(html.includes("Estimated passage tokens include the filename and citation locator header, and exclude inter-passage separators."));
  assert.ok(html.includes("Full context totals use the actual serialization of the complete context."));
  assert.ok(!html.includes("Chunk content tokens exclude"));
});

test("ledger includes rejected generation, both decision stages and cache subsets without double counting", () => {
  const html = exportHtmlReport([comparison()]);
  const accounting = html.slice(html.indexOf("<h3>Whole-export accounting</h3>"), html.indexOf("<section class=\"limitations\">"));
  assert.ok(accounting.includes("Adaptive RAG: answer generation</th><td>2</td><td>600</td><td>70</td><td>0</td><td>0</td><td>$0.001800</td>"));
  assert.ok(accounting.includes("Adaptive RAG: context sufficiency</th><td>2</td><td>300</td><td>0</td><td>0</td><td>0</td><td>$0.000030</td>"));
  assert.ok(accounting.includes("Adaptive RAG: answer verification</th><td>2</td><td>1,100</td><td>0</td><td>0</td><td>0</td><td>$0.000110</td>"));
  assert.ok(accounting.includes("Total</th><td>7</td><td>3,000</td><td>150</td><td>80</td><td>20</td><td>$0.004740</td>"), "all calls count once; cache subsets do not increase input total");
  assert.ok(html.includes("55.6%"), "context reduction uses cumulative 400, not final 300");
  assert.ok(html.includes("30.7%"), "cost includes both verification checks and the rejected generation");
  assert.ok(html.includes("Cache read and cache write tokens are subsets of input tokens"));
  assert.ok(html.includes("equivalent correctness and usefulness still require human review"));
});

test("all evidence, answers, reviews and metadata are text escaped; arbitrary credentials are never serialized", () => {
  const payload = `</title></style></script><img src="https://attacker.invalid/steal" onerror='alert(1)'>&`;
  const result = comparison();
  result.input.query = payload;
  result.baseline.answer = payload;
  result.adaptive.attempts[0].candidate!.answer = payload;
  result.adaptive.attempts[0].candidate!.citations = [payload];
  result.adaptive.passages = [chunk(payload, payload)];
  result.adaptive.passages[0].sourcePath = payload;
  result.adaptive.passages[0].title = payload;
  result.retrieval.revision = payload;
  result.adaptive.error = payload;
  Object.assign(result, { apiKey: "sk-secret-do-not-export", request: { authorization: "Bearer another-secret" } });
  Object.assign(result.input, { apiKey: "sk-secret-in-form", decisionModel: payload });
  const html = exportHtmlReport([result], { "run-1": payload }, { title: payload, generatedAt: payload, suiteId: payload, startedAt: payload });
  assert.ok(html.includes("&lt;/script&gt;&lt;img src=&quot;https://attacker.invalid/steal&quot; onerror=&#39;alert(1)&#39;&gt;&amp;"));
  assert.ok(!html.includes(payload));
  assert.doesNotMatch(html, /<script\b|<img\b|<iframe\b|<link\b|<form\b/i);
  assert.ok(!html.includes("sk-secret"));
  assert.ok(!html.includes("another-secret"));
  assert.ok(html.includes("default-src 'none'"));
  assert.equal((html.match(/<style>/g) ?? []).length, 1);
  assert.equal((html.match(/<\/style>/g) ?? []).length, 1);
  assert.match(html, /^<!doctype html>\n<html lang="en">/);
});

test("malformed structured output retains escaped raw candidate and its recorded billed usage", () => {
  const result = comparison();
  result.adaptive.attempts[0] = attempt({ candidate: null, rawCandidate: `not JSON </pre><script>alert('x')</script>`, outcome: "error", verification: null, error: "INVALID_ANSWER" });
  const html = exportHtmlReport([result]);
  assert.ok(html.includes("not JSON &lt;/pre&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
  assert.ok(html.includes("Its billed usage remains included."));
  assert.ok(html.includes("1 calls · 200 input tokens · 30 output tokens"));
  assert.ok(html.includes("$0.000700"));
  assert.doesNotMatch(html, /<script\b/);
});

test("full evidence includes line locators and all duplicate source occurrences", () => {
  const result = comparison();
  result.adaptive.passages = [{ ...second, filename: "model.bdf", sourcePath: "consortium/structures/model.bdf", format: "bdf", lineStart: 140, lineEnd: 170, sources: [
    { documentId: "case-a", filename: "model.bdf", sourcePath: "cases/a/model.bdf", format: "bdf", lineStart: 140, lineEnd: 170 },
    { documentId: "case-b", filename: "analysis.f06", sourcePath: "cases/b/analysis.f06", format: "f06", page: 9 },
  ] }];
  const html = exportHtmlReport([result]);
  for (const text of ["consortium/structures/model.bdf", "Lines 140–170, part 1", "All source occurrences", "cases/a/model.bdf", "cases/b/analysis.f06", "Page 9", "document case-b", "bdf", "f06"]) assert.ok(html.includes(text), text);
});

test("incomplete costs and mismatched outcomes suppress saving claims even if stale percentages exist", () => {
  const result = comparison();
  result.adaptive.outcome = "error";
  result.adaptive.answer = "The verification provider failed.";
  result.adaptive.usageComplete = false;
  result.adaptive.finalContextTokens = 0;
  result.contextSavedPercent = 99.9;
  result.costSavedPercent = 99.9;
  const html = exportHtmlReport([result], {}, { expectedQuestions: 5, completedQuestions: 1, status: "failed" });
  assert.ok(html.includes("Partial suite export: 1 recorded comparisons / 5 expected questions."));
  assert.ok(html.includes("Suite status: failed."));
  assert.ok(html.includes("Failed calls may have incurred unreported tokens or costs"));
  assert.ok(html.includes("incomplete; reported amounts only"));
  assert.ok(html.includes("The methodologies produced different final outcomes."));
  assert.ok(html.includes("Not comparable"));
  assert.ok(!html.includes("99.9%"));
  assert.ok(html.includes("Aggregate all-API cost reduction · 0 eligible pairs"));
  assert.ok(html.includes("$0.004740"), "the known cost remains visible rather than becoming zero");
});

test("abstention does not produce an answer-equivalent cost reduction", () => {
  const result = comparison();
  result.adaptive = { ...branch(true), outcome: "no_evidence", answer: "Insufficient evidence.", attempts: [], generatorCalled: false, generatorContextTokens: 0, finalContextTokens: 0, generationUsage: zeroUsage(), generationCostUsd: 0, stopReason: "max_n", verificationUsage: zeroUsage(), verificationCostUsd: 0, decisionUsage: usage(300), decisionCostUsd: 0.00003, totalCostUsd: 0.00003 };
  const html = exportHtmlReport([result]);
  assert.ok(html.includes("Abstained: insufficient evidence"));
  assert.ok(html.includes("Abstention is not an answer-quality equivalent saving."));
  assert.ok(html.includes("No answer generation was attempted."));
  assert.ok(html.includes("Aggregate context reduction · 0 eligible pairs"));
  assert.ok(html.includes("$0.000030"));
});

test("aggregate reductions use weighted totals and preserve more-expensive adaptive runs", () => {
  const firstRun = comparison();
  const secondRun = comparison({ id: "run-2" });
  secondRun.baseline = { ...secondRun.baseline, totalCostUsd: 0.0001, generatorContextTokens: 100 };
  secondRun.adaptive = { ...secondRun.adaptive, totalCostUsd: 0.0002, generatorContextTokens: 200 };
  secondRun.costSavedPercent = -100;
  secondRun.contextSavedPercent = -100;
  const html = exportHtmlReport([firstRun, secondRun]);
  assert.ok(html.includes("Aggregate context reduction · 2 eligible pairs</span><strong>40.0%</strong>"));
  assert.ok(html.includes("Aggregate all-API cost reduction · 2 eligible pairs</span><strong>26.2%</strong>"));
  assert.ok(html.includes("-100.0%"));
  assert.ok(html.includes("Negative reduction means the adaptive method used more context or cost more."));
});

test("empty and cancelled suites export a valid report without invented savings", () => {
  const html = exportHtmlReport([], {}, { expectedQuestions: 12, completedQuestions: 0, status: "cancelled" });
  assert.ok(html.includes("No live comparisons are available in this export."));
  assert.ok(html.includes("Partial suite export: 0 recorded comparisons / 12 expected questions."));
  assert.ok(html.includes("Suite status: cancelled."));
  assert.ok(html.includes("$0.000000"));
  assert.ok(html.includes("Not comparable"));
  assert.ok(!html.includes("NaN"));
  assert.ok(!html.includes("Infinity"));
  assert.doesNotMatch(html, /id="question-\d/);
  assert.ok(html.endsWith("</body></html>"));
});

test("report works without a browser, external assets or runtime scripts and includes print styles", () => {
  const html = exportHtmlReport([comparison()]);
  assert.doesNotMatch(html, /<script\b|<link\b|@import\b|url\(/i);
  assert.ok(html.includes("@media print"));
  assert.ok(html.includes("<details"));
  assert.ok(html.includes("No API key, external scripts, fonts or network resources are included."));
  assert.ok(html.includes("Suite completeness was not supplied."));
});


test("multi-provider reports retain selected answer and decision models, service, pricing and cache policy", () => {
  const anthropic = comparison({ id: "anthropic-run", provider: "Anthropic configured provider", input: { ...defaultInput, mode: "live", query: "Check the invented operating limit with Claude.", provider: "anthropic", generationModel: providerConfigs.anthropic.defaultGenerationModel, decisionModel: providerConfigs.anthropic.defaultDecisionModel } });
  const google = comparison({ id: "google-run", provider: "Google configured provider", input: { ...defaultInput, mode: "live", query: "Check the invented operating limit with Gemini.", provider: "google", generationModel: providerConfigs.google.defaultGenerationModel, decisionModel: providerConfigs.google.defaultDecisionModel } });
  const html = exportHtmlReport([anthropic, google]);
  for (const [providerId, config] of [["anthropic", providerConfigs.anthropic], ["google", providerConfigs.google]] as const) {
    assert.ok(html.includes(`<dt>Selected provider ID</dt><dd>${providerId}</dd>`));
    assert.ok(html.includes(`<dt>Requested answer model</dt><dd>${config.defaultGenerationModel}</dd>`));
    assert.ok(html.includes(`<dt>Requested decision model</dt><dd>${config.defaultDecisionModel}</dd>`));
    assert.ok(html.includes(config.decisionService));
    assert.ok(html.includes(config.pricingSource));
    assert.ok(html.includes(config.decisionSource));
    assert.ok(html.includes(config.cachePolicy.replaceAll("&", "&amp;").replaceAll("'", "&#39;")));
  }
  assert.ok(html.includes("LLM judge · generated probability estimates"));
  assert.ok(html.includes("Native decision API"));
  assert.ok(html.includes("Anthropic Haiku decisions are generated-score LLM judgments and also incur output charges"));
  assert.ok(html.includes("Gemini implicit caching cannot be disabled by this app"));
  assert.ok(html.includes("Decision probabilities are not calibrated across providers"));
  assert.ok(html.includes("not the native Anthropic or Gemini tokenizer"));
  assert.ok(html.includes("This aggregate is not a provider leaderboard"));
  assert.ok(html.includes("Provider / models"));
  assert.ok(html.includes("2026-12-01"), "each comparison retains its recorded pricing snapshot date");
});
