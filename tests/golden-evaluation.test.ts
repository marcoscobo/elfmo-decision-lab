import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/lib/compare";
import { evaluateGoldenCase } from "../src/lib/golden-evaluation";
import type { GoldenJudge, GoldenJudgment } from "../src/lib/golden-evaluation-types";
import type { GoldenQuestionContext } from "../src/lib/golden-types";
import { providerConfigs } from "../src/lib/models";
import { cost } from "../src/lib/pricing";
import { ProviderError, type Provider } from "../src/lib/provider";
import { defaultInput, type Comparison, type Passage, type RunInput, type Usage } from "../src/lib/types";

const query = "What colour is the demonstration unit?";
const reference = "PRIVATE-REFERENCE-MARKER: the unit is blue.";
const context: GoldenQuestionContext = {
  dataset: { id: "synthetic", name: "Synthetic golden dataset", revision: "test-r1", sourceFile: "synthetic.csv", questionCount: 1 },
  question: { id: "q1", question: query, referenceAnswer: reference },
};
const usage = (input = 100, output = 0): Usage => ({ input, output, cached: 0, cacheWrite: 0, calls: 1 });
const judgment = (patch: Partial<GoldenJudgment> = {}): GoldenJudgment => ({ correct: 0.99, complete: 0.99, noContradiction: 0.99, usage: usage(), model: "test-decision-model", ...patch });
const passages: Passage[] = [1, 2].map(n => ({ id: `P${n}`, documentId: "D1", filename: "synthetic.pdf", title: "Synthetic", collection: "test", page: n, part: 1, text: n === 1 ? "The demonstration unit is blue." : "The blue unit is ready.", score: 2 / n, tokens: 10 }));

async function fixture(providerId: RunInput["provider"] = "openai") {
  const config = providerConfigs[providerId];
  const input: RunInput = { ...defaultInput, query, mode: "live", initialN: 1, maxN: 2, provider: providerId, generationModel: config.defaultGenerationModel, decisionModel: config.defaultDecisionModel };
  const methodCalls: unknown[] = [];
  const provider: Provider = {
    async generate(run, selected) {
      methodCalls.push({ phase: "generate", query: run.query, passages: selected });
      return { answer: { answer: `It is blue [${selected[0].id}].`, answered: true, citations: [selected[0].id] }, usage: usage(200 * selected.length, 20), model: input.generationModel };
    },
    async assess(question, selected) { methodCalls.push({ phase: "assess", query: question, passages: selected }); return { sufficient: 0.99, relevant: 0.99, usage: usage(), model: input.decisionModel }; },
    async verify(question, selected, candidate) { methodCalls.push({ phase: "verify", query: question, passages: selected, candidate }); return { grounded: 0.99, complete: 0.99, useful: 0.99, usage: usage(), model: input.decisionModel }; },
  };
  const comparison = await compare(input, provider, { passages, totalMatches: 2, contextTokens: 20, budgetLimited: false, revision: "synthetic-rag", searchMs: 1 });
  return { comparison, methodCalls };
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

test("golden evaluation runs after comparison and keeps references out of all method prompts and ledgers", async () => {
  const { comparison, methodCalls } = await fixture();
  const before = JSON.stringify(comparison), methodCallCount = methodCalls.length;
  freezeDeep(comparison);
  const judged: unknown[] = [];
  const judge: GoldenJudge = async (question, expected, candidate) => {
    judged.push({ question, expected, candidate }); return judgment();
  };
  const result = await evaluateGoldenCase(comparison, context, judge);
  assert.equal(judged.length, 2);
  for (const entry of judged as { question: string; expected: string; candidate: { answer: string; answered: boolean; citations: string[] } }[]) {
    assert.equal(entry.question, query); assert.equal(entry.expected, reference);
    assert.equal(entry.candidate.answer, "It is blue [P1].");
    assert.equal(entry.candidate.answered, true); assert.deepEqual(entry.candidate.citations, ["P1"]);
  }
  assert.equal(JSON.stringify(comparison), before);
  assert.equal(methodCalls.length, methodCallCount);
  assert.ok(!JSON.stringify(methodCalls).includes("PRIVATE-REFERENCE-MARKER"));
  assert.ok(!JSON.stringify(comparison).includes("PRIVATE-REFERENCE-MARKER"));
  assert.equal(result.comparison, comparison);
  assert.equal(result.evaluation.usage.calls, 2);
  assert.equal(result.evaluation.costUsd, 2 * cost(usage(), comparison.input.decisionModel, true));
  assert.equal(result.totalCostUsd, comparison.totalCostUsd + result.evaluation.costUsd);
  assert.equal(result.qualityMatched, true);
  assert.equal(result.validatedContextSavedPercent, comparison.contextSavedPercent);
  assert.equal(result.validatedCostSavedPercent, comparison.costSavedPercent);
});

test("mismatched golden rows fail before any reference judge is called", async () => {
  const { comparison } = await fixture(); let calls = 0;
  await assert.rejects(() => evaluateGoldenCase(comparison, { ...context, question: { ...context.question, question: "Another question?" } }, async () => { calls++; return judgment(); }), /GOLDEN_QUESTION_MISMATCH/);
  assert.equal(calls, 0);
});

test("all three reference criteria must meet the configured threshold", async () => {
  const { comparison } = await fixture();
  const pass = await evaluateGoldenCase(comparison, context, async () => judgment({ correct: 0.8, complete: 0.8, noContradiction: 0.8 }));
  assert.equal(pass.evaluation.baseline.outcome, "pass");
  for (const criterion of ["correct", "complete", "noContradiction"] as const) {
    const result = await evaluateGoldenCase(comparison, context, async () => judgment({ [criterion]: 0.79 }));
    assert.equal(result.evaluation.baseline.outcome, "fail");
    assert.equal(result.evaluation.adaptive.accepted, false);
    assert.equal(result.qualityMatched, false);
    assert.equal(result.validatedContextSavedPercent, null);
    assert.equal(result.validatedCostSavedPercent, null);
    assert.equal(result.usageComplete, true);
  }
});

test("unpublished abstentions, rejected candidates and method errors are retained without golden judge calls", async () => {
  const { comparison } = await fixture();
  let calls = 0;
  const judge: GoldenJudge = async () => { calls++; return judgment(); };
  for (const outcome of ["no_evidence", "unverified", "error"] as const) {
    const modified: Comparison = { ...comparison, adaptive: { ...comparison.adaptive, outcome, usageComplete: outcome !== "error" } };
    const result = await evaluateGoldenCase(modified, context, judge);
    assert.equal(result.evaluation.baseline.outcome, "pass");
    assert.equal(result.evaluation.adaptive.outcome, "not_answered");
    assert.equal(result.evaluation.adaptive.usage.calls, 0);
    assert.equal(result.evaluation.adaptive.costUsd, 0);
    assert.equal(result.evaluation.adaptive.accepted, false);
    assert.equal(result.qualityMatched, false);
    assert.equal(result.validatedCostSavedPercent, null);
    assert.equal(result.usageComplete, outcome !== "error");
  }
  assert.equal(calls, 3);
});

test("one golden judge failure preserves the other evaluation and marks unknown usage incomplete", async () => {
  const { comparison } = await fixture(); let calls = 0;
  const result = await evaluateGoldenCase(comparison, context, async () => {
    if (++calls === 1) throw Error("Network failure"); return judgment();
  });
  assert.equal(result.evaluation.baseline.outcome, "error");
  assert.equal(result.evaluation.baseline.usage.calls, 1);
  assert.equal(result.evaluation.baseline.usageComplete, false);
  assert.equal(result.evaluation.baseline.scores.correct, null);
  assert.equal(result.evaluation.adaptive.outcome, "pass");
  assert.equal(result.evaluation.usage.calls, 2);
  assert.equal(result.evaluation.usageComplete, false);
  assert.equal(result.usageComplete, false);
  assert.equal(result.qualityMatched, false);
  assert.equal(result.validatedCostSavedPercent, null);
  assert.equal(result.totalCostUsd, comparison.totalCostUsd + result.evaluation.adaptive.costUsd);
  assert.equal(result.comparison.baseline.outcome, "answer");
});

test("partially reported and refused golden calls retain billed usage without approving an answer", async () => {
  const { comparison } = await fixture("anthropic");
  const reported = usage(120, 35);
  for (const complete of [false, true]) {
    const result = await evaluateGoldenCase(comparison, context, async () => { throw new ProviderError("DECISION_REFUSED", 502, reported, "reported-haiku", undefined, complete); });
    assert.equal(result.evaluation.baseline.outcome, "error");
    assert.deepEqual(result.evaluation.baseline.usage, reported);
    assert.equal(result.evaluation.baseline.model, "reported-haiku");
    assert.equal(result.evaluation.usageComplete, complete);
    assert.equal(result.evaluation.costUsd, 2 * cost(reported, "claude-haiku-5-5", true));
    assert.ok(result.evaluation.costUsd > 2 * cost({ ...reported, output: 0 }, "claude-haiku-5-5", true));
    assert.equal(result.qualityMatched, false);
  }
});

test("invalid golden scores fail closed and retain a reported call exactly once", async () => {
  const { comparison } = await fixture();
  for (const invalid of [NaN, -0.01, 1.01, Infinity]) {
    const result = await evaluateGoldenCase(comparison, context, async () => judgment({ complete: invalid }));
    assert.equal(result.evaluation.baseline.outcome, "error");
    assert.equal(result.evaluation.baseline.scores.complete, null);
    assert.equal(result.evaluation.baseline.usage.calls, 1);
    assert.equal(result.evaluation.usage.calls, 2);
    assert.equal(result.evaluation.costUsd, 2 * cost(usage(), comparison.input.decisionModel, true));
    assert.equal(result.usageComplete, true);
    assert.equal(result.qualityMatched, false);
  }
});

test("only the published answer is graded and incomplete method usage suppresses validated savings", async () => {
  const { comparison } = await fixture();
  const modified: Comparison = { ...comparison, baseline: { ...comparison.baseline, answer: "The published answer is blue [P1].", usageComplete: false, attempts: [...comparison.baseline.attempts, { ...comparison.baseline.attempts[0], candidate: { answer: "A rejected answer is green [P1].", answered: true, citations: ["P1"] }, accepted: false, outcome: "rejected" }] } };
  const candidates: string[] = [];
  const result = await evaluateGoldenCase(modified, context, async (_question, _reference, candidate) => { candidates.push(candidate.answer); return judgment(); });
  assert.ok(candidates.includes("The published answer is blue [P1]."));
  assert.ok(!candidates.some(answer => answer.includes("green")));
  assert.equal(result.evaluation.baseline.outcome, "pass");
  assert.equal(result.evaluation.adaptive.outcome, "pass");
  assert.equal(result.qualityMatched, false);
  assert.equal(result.usageComplete, false);
  assert.equal(result.validatedContextSavedPercent, null);
  assert.equal(result.validatedCostSavedPercent, null);
});

test("validated reductions retain negative savings instead of claiming an improvement", async () => {
  const { comparison } = await fixture();
  const modified: Comparison = { ...comparison, adaptive: { ...comparison.adaptive, generatorContextTokens: comparison.baseline.generatorContextTokens * 2, totalCostUsd: comparison.baseline.totalCostUsd * 2 } };
  const result = await evaluateGoldenCase(modified, context, async () => judgment());
  assert.equal(result.qualityMatched, true);
  assert.equal(result.validatedContextSavedPercent, -100);
  assert.equal(result.validatedCostSavedPercent, -100);
});
