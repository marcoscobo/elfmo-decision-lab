import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";

const privateCorpus = { skip: existsSync("data/rag-index.json.gz") ? false : "Private corpus is excluded from Git; supply the authorised local index to run this integration test." };
import { compare, preview } from "../src/lib/compare";
import { examples } from "../src/lib/scenarios";
import { createLiveProvider, parseDecisions, parseVerification, ProviderError, type Provider } from "../src/lib/provider";
import { defaultInput, inputSchema, type RunInput, type Passage, type Retrieval, type Usage } from "../src/lib/types";
import { contextTokenCount, contextText, corpusManifest, loadIndex, ladder, retrieve } from "../src/lib/rag";
import { cost } from "../src/lib/pricing";

const input = (patch: Partial<RunInput> = {}): RunInput => ({ ...defaultInput, mode: "live", query: "What is the ready indicator colour?", maxN: 10, ...patch });
const usage = (input = 100, output = 10): Usage => ({ input, output, cached: 0, cacheWrite: 0, calls: 1 });
const passages: Passage[] = Array.from({ length: 10 }, (_, i) => ({ id: `TEST-p${i + 1}`, documentId: "TEST", filename: "manual.pdf", title: "Manual", page: i + 1, part: 1, collection: "test", text: `Evidence passage ${i + 1}. The indicator is blue when ready.`, score: 10 - i, tokens: 22 }));
function retrieval(n = 10, patch: Partial<Retrieval> = {}): Retrieval { return { passages: passages.slice(0, n), contextTokens: contextTokenCount(passages.slice(0, n)), totalMatches: n, budgetLimited: false, revision: "test-index", searchMs: 1, ...patch }; }
function provider(overrides: Partial<Provider> = {}): Provider {
  return {
    async generate(_, selected) { return { answer: { answer: `It is blue [${selected[0].id}].`, answered: true, citations: [selected[0].id] }, usage: usage(contextTokenCount(selected) + 60, 15), model: "gpt-6-sol" }; },
    async assess(_, selected) { return { sufficient: selected.length >= 4 ? 0.99 : 0.2, relevant: 0.99, usage: usage(contextTokenCount(selected) + 100, 0), model: "gpt-6-luna" }; },
    async verify(_, selected) { return { grounded: 0.99, complete: 0.99, useful: 0.99, usage: usage(contextTokenCount(selected) + 180, 0), model: "gpt-6-luna" }; },
    ...overrides,
  };
}
test("adaptive retrieval expands the same ranked prefix and stops at first sufficient context", async () => {
  const checked: string[][] = [], generated: string[][] = [];
  const base = provider();
  const result = await compare(input(), provider({
    async assess(q, p) { checked.push(p.map(x => x.id)); return base.assess(q, p); },
    async generate(i, p) { generated.push(p.map(x => x.id)); return base.generate(i, p); },
  }), retrieval());
  assert.deepEqual(checked.map(p => p.length), [2, 4]);
  assert.deepEqual(checked[1].slice(0, 2), checked[0]);
  assert.deepEqual(generated.map(p => p.length).sort((a, b) => a - b), [4, 10]);
  assert.equal(result.adaptive.stopReason, "sufficient");
  assert.equal(result.adaptive.outcome, "answer");
  assert.equal(result.baseline.outcome, "answer");
  assert.equal(result.adaptive.decisionUsage.calls, 3);
  assert.equal(result.adaptive.sufficiencyUsage.calls, 2);
  assert.equal(result.adaptive.verificationUsage.calls, 1);
  assert.equal(result.baseline.generationUsage.calls, 1);
  assert.equal(result.adaptive.generationUsage.calls, 1);
  assert.ok(result.contextSavedPercent! > 0);
});
test("every decision step is counted, including repeated context, and output is priced", async () => {
  const result = await compare(input(), provider(), retrieval());
  const expectedDecisionInput = result.adaptive.steps.reduce((sum, s) => sum + s.usage.input, 0) + result.adaptive.attempts.reduce((sum, a) => sum + (a.verification?.usage.input ?? 0), 0);
  assert.equal(result.adaptive.decisionUsage.input, expectedDecisionInput);
  assert.ok(Math.abs(result.adaptive.decisionCostUsd - cost(usage(expectedDecisionInput, 0), "gpt-6-luna", true)) < 1e-12);
  assert.equal(result.adaptive.totalCostUsd, result.adaptive.decisionCostUsd + result.adaptive.generationCostUsd);
  assert.equal(result.totalCostUsd, result.baseline.totalCostUsd + result.adaptive.totalCostUsd);
  assert.ok(result.baseline.generationCostUsd > result.baseline.generationUsage.input * 2 / 1e6);
});
test("an insufficient final context stops without generating an adaptive answer", async () => {
  const result = await compare(input(), provider({ async assess() { return { sufficient: 0.1, relevant: 0.9, model: "gpt-6-luna", usage: usage(100, 0) }; } }), retrieval());
  assert.deepEqual(result.adaptive.steps.map(s => s.n), [2, 4, 8, 10]);
  assert.equal(result.adaptive.stopReason, "max_n");
  assert.equal(result.adaptive.generatorCalled, false);
  assert.equal(result.adaptive.outcome, "no_evidence");
  assert.equal(result.adaptive.generationCostUsd, 0);
  assert.equal(result.contextSavedPercent, null, "abstention must not become a context saving claim");
});
test("ranked-results exhaustion and token-budget limits are distinct stop reasons", async () => {
  for (const [pool, expected] of [[retrieval(3), "exhausted"], [retrieval(3, { budgetLimited: true }), "context_limit"]] as const) {
    const result = await compare(input(), provider({ async assess() { return { sufficient: 0.1, relevant: 0.99, model: "gpt-6-luna", usage: usage() }; } }), pool);
    assert.equal(result.adaptive.stopReason, expected);
    assert.deepEqual(result.adaptive.steps.map(s => s.n), [2, 3]);
    assert.equal(result.adaptive.generatorCalled, false);
    assert.equal(result.baseline.passages.length, 3);
  }
});
test("no matches means no provider calls, no fabricated usage and no saving percentage", async () => {
  const api = provider({ async generate() { throw Error("must not call"); }, async assess() { throw Error("must not call"); } });
  const result = await compare(input(), api, retrieval(0));
  assert.equal(result.baseline.stopReason, "empty");
  assert.equal(result.adaptive.stopReason, "empty");
  assert.equal(result.totalCostUsd, 0);
  assert.equal(result.costSavedPercent, null);
  assert.equal(result.adaptive.decisionUsage.calls, 0);
  assert.equal(result.baseline.generatorCalled, false);
});
test("matching evidence that cannot fit the token budget is a context limit rather than an empty index", async () => {
  const result = await compare(input(), provider({ async generate() { throw Error("must not call"); }, async assess() { throw Error("must not call"); } }), retrieval(0, { totalMatches: 12, budgetLimited: true }));
  assert.equal(result.adaptive.stopReason, "context_limit");
  assert.equal(result.baseline.stopReason, "context_limit");
  assert.equal(result.adaptive.generationUsage.calls + result.adaptive.decisionUsage.calls, 0);
  assert.equal(result.totalCostUsd, 0);
  assert.equal(result.costSavedPercent, null);
});
test("both predicates must pass, not just keyword relevance or sufficiency", async () => {
  const result = await compare(input(), provider({ async assess() { return { sufficient: 0.99, relevant: 0.2, usage: usage(), model: "gpt-6-luna" }; } }), retrieval());
  assert.equal(result.adaptive.generatorCalled, false);
});
test("extra decisions can create a negative cost reduction", async () => {
  const result = await compare(input({ generationModel: "gpt-6-luna" }), provider({
    async assess(_, p) { return { sufficient: p.length === 10 ? 0.99 : 0.1, relevant: 0.99, usage: usage(50000, 0), model: "gpt-6-luna" }; },
  }), retrieval());
  assert.ok(result.costSavedPercent! < 0);
  assert.equal(result.contextSavedPercent, 0);
});
test("provider errors never approve evidence; successful branch is preserved and cost is incomplete", async () => {
  for (const error of [new ProviderError("DECISION_REFUSED"), new ProviderError("UPSTREAM_ERROR", 429), Error("sk-secret-not-for-display")]) {
    const result = await compare(input(), provider({ async assess() { throw error; } }), retrieval());
    assert.equal(result.adaptive.stopReason, "provider_error");
    assert.equal(result.adaptive.outcome, "error");
    assert.equal(result.adaptive.generatorCalled, false);
    assert.equal(result.adaptive.usageComplete, false);
    assert.equal(result.adaptive.decisionUsage.calls, 1);
    assert.equal(result.baseline.outcome, "answer");
    assert.equal(result.costSavedPercent, null);
    assert.equal(JSON.stringify(result).includes("sk-secret"), false);
  }
});
test("generation failure does not erase the decision ledger or the other branch", async () => {
  const base = provider();
  const result = await compare(input(), provider({ async generate(i, p) { if (p.length === 4) throw Error("failed"); return base.generate(i, p); } }), retrieval());
  assert.equal(result.adaptive.outcome, "error");
  assert.equal(result.adaptive.decisionUsage.calls, 2);
  assert.equal(result.adaptive.usageComplete, false);
  assert.equal(result.baseline.outcome, "answer");
  assert.equal(result.costSavedPercent, null);
});
test("partially reported failure usage retains known tokens while marking total costs incomplete", async () => {
  const base = provider();
  const result = await compare(input(), provider({
    async generate(i, p) {
      if (p.length === 4) throw new ProviderError("INVALID_GENERATION", 502, usage(71, 0), "gpt-6-sol", "An incomplete candidate", false);
      return base.generate(i, p);
    },
  }), retrieval());
  assert.equal(result.adaptive.outcome, "error");
  assert.equal(result.adaptive.generationUsage.input, 71);
  assert.equal(result.adaptive.generationUsage.calls, 1);
  assert.ok(result.adaptive.generationCostUsd > 0);
  assert.equal(result.adaptive.usageComplete, false);
  assert.equal(result.adaptive.attempts[0].usageComplete, false);
  assert.equal(result.adaptive.attempts[0].rawCandidate, "An incomplete candidate");
  assert.equal(result.costSavedPercent, null);
  assert.equal(result.contextSavedPercent, null);
});
test("invalid probabilities cannot pass and do not double count a reported call", async () => {
  const result = await compare(input(), provider({ async assess() { return { sufficient: NaN, relevant: 0.99, usage: usage(), model: "test" }; } }), retrieval());
  assert.equal(result.adaptive.outcome, "error");
  assert.equal(result.adaptive.decisionUsage.calls, 1);
});
test("unknown citations are flagged instead of being presented as verified answers", async () => {
  const result = await compare(input(), provider({ async generate() { return { answer: { answered: true, answer: "Blue [MADE-UP].", citations: ["MADE-UP"] }, usage: usage(), model: "test" }; } }), retrieval());
  assert.equal(result.adaptive.outcome, "unverified");
  assert.equal(result.baseline.citationsValid, false);
  assert.equal(result.adaptive.attempts.length, 3);
  assert.equal(result.adaptive.finalContextTokens, 0);
  assert.equal(result.adaptive.answer.includes("Blue [MADE-UP]"), false);
  assert.equal(result.contextSavedPercent, null);
  assert.equal(result.costSavedPercent, null);
});
test("answer checks retry at strictly larger N and count all rejected generation contexts and calls", async () => {
  const generated = new Map<number, string>(); const checks: number[] = [];
  const result = await compare(input(), provider({
    async assess() { return { sufficient: 0.99, relevant: 0.99, usage: usage(31, 0), model: "gpt-6-luna" }; },
    async generate(_, selected) {
      const answer = `Candidate at ${selected.length}: blue [${selected[0].id}].`;
      generated.set(selected.length, answer);
      return { answer: { answer, answered: true, citations: [selected[0].id] }, usage: usage(200, 17), model: "gpt-6-sol" };
    },
    async verify(_, selected, answer) {
      checks.push(selected.length);
      assert.equal(answer.answer, generated.get(selected.length));
      assert.deepEqual(selected.map(p => p.id), passages.slice(0, selected.length).map(p => p.id));
      return { grounded: selected.length === 2 ? 0.2 : 0.99, complete: selected.length === 4 ? 0.3 : 0.99, useful: selected.length === 8 ? 0.4 : 0.99, usage: usage(47, 0), model: "gpt-6-luna" };
    },
  }), retrieval());
  assert.deepEqual(checks, [2, 4, 8, 10]);
  assert.deepEqual(result.adaptive.attempts.map(a => a.outcome), ["rejected", "rejected", "rejected", "accepted"]);
  assert.equal(result.adaptive.answer, generated.get(10));
  assert.equal(result.adaptive.generationUsage.calls, 4);
  assert.equal(result.adaptive.generationUsage.output, 68);
  assert.equal(result.adaptive.decisionUsage.calls, 8);
  assert.equal(result.adaptive.sufficiencyUsage.input, 31 * 4);
  assert.equal(result.adaptive.verificationUsage.input, 47 * 4);
  assert.equal(result.adaptive.decisionUsage.input, (31 + 47) * 4);
  assert.equal(result.adaptive.generatorContextTokens, [2, 4, 8, 10].reduce((sum, n) => sum + contextTokenCount(passages.slice(0, n)), 0));
  assert.equal(result.adaptive.finalContextTokens, contextTokenCount(passages));
  assert.ok(result.contextSavedPercent! < 0, "repeated discarded contexts cannot be advertised as savings");
  assert.ok(result.costSavedPercent! < 0);
  assert.equal(result.baseline.verificationUsage.calls, 0);
  assert.equal(result.baseline.decisionUsage.calls, 0);
  assert.equal(result.baseline.attempts.length, 1);
  assert.equal(result.baseline.attempts[0].verification, null);
  assert.equal(result.adaptive.generationCostUsd, result.adaptive.attempts.reduce((sum, a) => sum + a.costUsd, 0));
});
test("a rejection restarts sufficiency checking at the next N before another generation", async () => {
  const base = provider(); const generations: number[] = [];
  const result = await compare(input(), provider({
    async assess(_, selected) { return { sufficient: selected.length === 4 ? 0.1 : 0.99, relevant: 0.99, usage: usage(10, 0), model: "gpt-6-luna" }; },
    async generate(i, p) { generations.push(p.length); return base.generate(i, p); },
    async verify(_, p) { return { grounded: p.length >= 8 ? 0.99 : 0.1, complete: 0.99, useful: 0.99, usage: usage(10, 0), model: "gpt-6-luna" }; },
  }), retrieval());
  assert.deepEqual(result.adaptive.steps.map(s => s.n), [2, 4, 8]);
  assert.deepEqual(result.adaptive.attempts.map(a => a.n), [2, 8]);
  assert.deepEqual(generations.sort((a, b) => a - b), [2, 8, 10]);
  assert.equal(result.adaptive.outcome, "answer");
});
test("valid source IDs do not approve an unsupported answer and the final rejected candidate stays in history", async () => {
  for (const [pool, stopReason] of [[retrieval(3), "exhausted"], [retrieval(3, { budgetLimited: true }), "context_limit"], [retrieval(10), "max_n"]] as const) {
    const result = await compare(input(), provider({
      async assess() { return { sufficient: 0.99, relevant: 0.99, usage: usage(), model: "gpt-6-luna" }; },
      async generate(_, p) { return { answer: { answer: `Unsupported pink claim [${p[0].id}].`, answered: true, citations: [p[0].id] }, usage: usage(), model: "gpt-6-sol" }; },
      async verify() { return { grounded: 0.1, complete: 0.99, useful: 0.99, usage: usage(), model: "gpt-6-luna" }; },
    }), pool);
    assert.equal(result.adaptive.outcome, "unverified");
    assert.equal(result.adaptive.stopReason, stopReason);
    assert.equal(result.adaptive.answer.includes("Unsupported pink claim"), false);
    assert.ok(result.adaptive.attempts.every(a => a.citationsValid && !a.accepted && a.verification?.grounded === 0.1));
    assert.ok(result.adaptive.attempts.at(-1)!.candidate!.answer.includes("Unsupported pink claim"));
    assert.equal(result.adaptive.finalContextTokens, 0);
    assert.equal(result.contextSavedPercent, null);
    assert.equal(result.costSavedPercent, null);
  }
});
test("generator abstentions and mismatched declared/inline citations cannot pass even optimistic model checks", async () => {
  for (const answer of [
    { answered: false, answer: "The evidence is incomplete.", citations: [] },
    { answered: true, answer: "Blue [TEST-p1].", citations: ["TEST-p2"] },
    { answered: true, answer: "Blue [TEST-p1], definitely [unknown source].", citations: ["TEST-p1"] },
  ]) {
    const result = await compare(input(), provider({ async generate() { return { answer, usage: usage(), model: "gpt-6-sol" }; } }), retrieval());
    assert.equal(result.adaptive.outcome, "unverified");
    assert.equal(result.adaptive.verificationUsage.calls, 3);
    assert.ok(result.adaptive.attempts.every(a => !a.accepted));
    assert.equal(result.adaptive.finalContextTokens, 0);
  }
});
test("verification failure preserves candidate and earlier ledgers but cannot approve or erase baseline", async () => {
  for (const error of [new ProviderError("DECISION_REFUSED", 502, usage(53, 0), "gpt-6-luna"), Error("sk-secret-verification")]) {
    const result = await compare(input(), provider({ async verify() { throw error; } }), retrieval());
    assert.equal(result.baseline.outcome, "answer");
    assert.equal(result.adaptive.outcome, "error");
    assert.equal(result.adaptive.stopReason, "provider_error");
    assert.equal(result.adaptive.attempts.length, 1);
    assert.ok(result.adaptive.attempts[0].candidate);
    assert.equal(result.adaptive.attempts[0].accepted, false);
    assert.equal(result.adaptive.attempts[0].verification?.accepted, false);
    assert.equal(result.adaptive.decisionUsage.calls, 3);
    assert.equal(result.adaptive.verificationUsage.calls, 1);
    assert.equal(result.adaptive.sufficiencyUsage.calls, 2);
    assert.equal(result.adaptive.generationUsage.calls, 1);
    assert.equal(result.adaptive.finalContextTokens, 0);
    assert.equal(result.contextSavedPercent, null);
    assert.equal(result.costSavedPercent, null);
    assert.equal(JSON.stringify(result).includes("sk-secret"), false);
    if (error instanceof ProviderError) { assert.equal(result.adaptive.verificationUsage.input, 53); assert.ok(result.adaptive.verificationCostUsd > 0); }
    else { assert.equal(result.adaptive.usageComplete, false); assert.equal(result.adaptive.attempts[0].verification?.usageComplete, false); }
  }
});
test("a baseline generation failure does not stop adaptive verification or invent comparable savings", async () => {
  const base = provider();
  const result = await compare(input(), provider({ async generate(i, p) { if (p.length === 10) throw Error("baseline failed"); return base.generate(i, p); } }), retrieval());
  assert.equal(result.baseline.outcome, "error");
  assert.equal(result.baseline.generationUsage.calls, 1);
  assert.equal(result.baseline.usageComplete, false);
  assert.equal(result.adaptive.outcome, "answer");
  assert.equal(result.adaptive.attempts[0].verification?.accepted, true);
  assert.equal(result.contextSavedPercent, null);
  assert.equal(result.costSavedPercent, null);
});
test("invalid verification probabilities fail closed without losing reported call usage", async () => {
  const result = await compare(input(), provider({ async verify() { return { grounded: Number.NaN, complete: 0.99, useful: 0.99, usage: usage(61, 0), model: "gpt-6-luna" }; } }), retrieval());
  assert.equal(result.adaptive.outcome, "error");
  assert.equal(result.adaptive.verificationUsage.calls, 1);
  assert.equal(result.adaptive.verificationUsage.input, 61);
  assert.equal(result.adaptive.attempts[0].verification?.grounded, null);
  assert.equal(result.adaptive.attempts[0].accepted, false);
});
test("preview uses real retrieval context and cost estimates without inventing model results", async () => {
  const result = await preview(input({ mode: "preview" }), retrieval());
  assert.deepEqual(result.ladder.map(s => s.n), [2, 4, 8, 10]);
  assert.ok(result.ladder[3].cumulativeDecisionInputOnlyUsd > result.ladder[0].cumulativeDecisionInputOnlyUsd);
  assert.equal(result.ladder[3].contextTokens, retrieval().contextTokens);
  assert.equal("answer" in result, false);
  assert.equal("costSavedPercent" in result, false);
  assert.equal("steps" in result, false);
});
test("pricing accounts for ordinary, cached, cache-write and output tokens", () => {
  const u = { input: 1000, output: 100, cached: 200, cacheWrite: 100, calls: 1 };
  assert.ok(Math.abs(cost(u, "gpt-6-sol") - 0.00269) < 1e-12);
  assert.ok(Math.abs(cost(u, "gpt-6-luna", true) - 0.0000845) < 1e-12);
});
test("input limits and doubling handle non-power-of-two caps", () => {
  assert.equal(inputSchema.safeParse(input()).success, true);
  for (const patch of [{ initialN: 11 }, { maxN: 129 }, { maxContextTokens: 1000 }, { query: "a" }, { query: "a".repeat(2001) }, { threshold: 1 }]) assert.equal(inputSchema.safeParse(input(patch)).success, false);
  assert.deepEqual(ladder(2, 10), [2, 4, 8, 10]);
  assert.deepEqual(ladder(8, 3), [3]);
  assert.deepEqual(ladder(2, 0), []);
});
test("decision contract rejects duplicate, absent, out-of-range, missing-usage and refused answers", () => {
  const raw = { model: "gpt-6-luna", usage: { input_tokens: 10 }, answers: [{ type: "predicate", name: "sufficient", probability: 0.9 }, { type: "predicate", name: "relevant", probability: 0.95 }] };
  assert.equal(parseDecisions(raw).sufficient, 0.9);
  for (const invalid of [{ ...raw, answers: [raw.answers[0], raw.answers[0]] }, { ...raw, answers: [] }, { ...raw, answers: [{ ...raw.answers[0], probability: 2 }, raw.answers[1]] }, { ...raw, usage: undefined }, { ...raw, answers: [{ type: "refusal", name: "sufficient" }] }]) assert.throws(() => parseDecisions(invalid));
});
test("answer-verification contract requires all three named estimates and retains refused usage", () => {
  const raw = { model: "gpt-6-luna", usage: { input_tokens: 92, input_tokens_details: { cached_tokens: 12, cache_write_tokens: 8 } }, answers: ["grounded", "complete", "useful"].map(name => ({ type: "predicate", name, probability: 0.94 })) };
  const parsed = parseVerification(raw);
  assert.equal(parsed.grounded, 0.94);
  assert.equal(parsed.complete, 0.94);
  assert.equal(parsed.useful, 0.94);
  assert.deepEqual(parsed.usage, { input: 92, output: 0, cached: 12, cacheWrite: 8, calls: 1 });
  for (const invalid of [{ ...raw, answers: raw.answers.slice(0, 2) }, { ...raw, answers: [raw.answers[0], raw.answers[1], raw.answers[1]] }, { ...raw, answers: [{ ...raw.answers[0], probability: -0.1 }, ...raw.answers.slice(1)] }, { ...raw, usage: undefined }]) assert.throws(() => parseVerification(invalid));
  assert.throws(() => parseVerification({ ...raw, answers: [{ type: "refusal", name: null }] }), error => error instanceof ProviderError && error.code === "DECISION_REFUSED" && error.usage?.input === 92);
});
test("live adapter sends independent contexts, disables caching and parses actual usage", async () => {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const answer = { answered: true, answer: "Blue [TEST-p1].", citations: ["TEST-p1"] };
  const transport: typeof fetch = async (url, init) => {
    const target = String(url), body = JSON.parse(String(init?.body)); requests.push({ url: target, body });
    if (target.endsWith("/decisions")) return Response.json({ model: "gpt-6-luna", usage: { input_tokens: 11 }, answers: body.questions.map((q: { name: string }) => ({ type: "predicate", name: q.name, probability: 0.99 })) });
    return Response.json({ id: "resp_test", object: "response", created_at: 1700000000, model: "gpt-6-sol", status: "completed", output: [{ type: "message", id: "msg_test", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(answer), annotations: [] }] }], usage: { input_tokens: 123, output_tokens: 45, total_tokens: 168, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } });
  };
  const api = createLiveProvider("test-not-a-real-credential", new AbortController().signal, transport);
  const decision = await api.assess(input().query, passages.slice(0, 2));
  const generated = await api.generate(input(), passages);
  const verification = await api.verify(input().query, passages.slice(0, 2), answer);
  assert.equal(decision.usage.input, 11);
  assert.deepEqual(generated.answer, answer);
  assert.equal(generated.usage.input, 123);
  assert.equal(generated.usage.output, 45);
  assert.equal(verification.grounded, 0.99);
  assert.equal(verification.complete, 0.99);
  assert.equal(verification.useful, 0.99);
  assert.equal(requests[0].url, "https://api.openai.com/v1/decisions");
  assert.deepEqual(requests[0].body.prompt_cache_options, { mode: "explicit" });
  assert.deepEqual(requests[1].body.prompt_cache_options, { mode: "explicit" });
  assert.equal(requests[1].body.store, false);
  assert.ok(String(requests[0].body.input).includes("TEST-p2"));
  assert.ok(!String(requests[0].body.input).includes("TEST-p3"));
  assert.ok(JSON.stringify(requests[1].body.input).includes("TEST-p10"));
  assert.deepEqual((requests[2].body.questions as { name: string }[]).map(q => q.name), ["grounded", "complete", "useful"]);
  assert.ok(String(requests[2].body.input).includes(JSON.stringify(answer)));
  assert.ok(String(requests[2].body.input).includes("TEST-p2"));
  assert.equal(String(requests[2].body.input).includes("TEST-p3"), false);
  assert.deepEqual(requests[2].body.prompt_cache_options, { mode: "explicit" });
  assert.equal(JSON.stringify(requests).includes("expectedEvidence"), false);
});
test("malformed structured generation retains reported billed tokens and raw candidate without publishing it", async () => {
  const rawCandidate = JSON.stringify({ wrong: "not the required answer structure" });
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/decisions")) {
      const body = JSON.parse(String(init?.body));
      return Response.json({ model: "gpt-6-luna", usage: { input_tokens: 11 }, answers: body.questions.map((q: { name: string }) => ({ type: "predicate", name: q.name, probability: 0.99 })) });
    }
    return Response.json({ id: "resp_invalid", object: "response", created_at: 1700000000, model: "gpt-6-sol", status: "completed", output: [{ type: "message", id: "msg_invalid", role: "assistant", status: "completed", content: [{ type: "output_text", text: rawCandidate, annotations: [] }] }], usage: { input_tokens: 73, output_tokens: 19, total_tokens: 92, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } });
  };
  const result = await compare(input(), createLiveProvider("test-not-a-real-credential", new AbortController().signal, transport), retrieval());
  for (const branch of [result.baseline, result.adaptive]) {
    assert.equal(branch.outcome, "error");
    assert.equal(branch.generationUsage.calls, 1);
    assert.equal(branch.generationUsage.input, 73);
    assert.equal(branch.generationUsage.output, 19);
    assert.equal(branch.usageComplete, true);
    assert.ok(branch.generationCostUsd > 0);
    assert.equal(branch.attempts[0].candidate, null);
    assert.equal(branch.attempts[0].rawCandidate, rawCandidate);
    assert.equal(branch.attempts[0].accepted, false);
    assert.equal(branch.finalContextTokens, 0);
    assert.equal(branch.answer.includes("not the required answer structure"), false);
  }
  assert.equal(result.costSavedPercent, null);
});
test("preindexed corpus retrieves every answerable example's source page", privateCorpus, async () => {
  const manifest = await corpusManifest();
  assert.equal(manifest.documentCount, manifest.documents.length);
  assert.ok(manifest.documentCount > 0);
  assert.ok(manifest.passageCount > 0);
  assert.equal(JSON.stringify(manifest).includes("/Users/"), false);
  const filenames = new Set(manifest.documents.map(d => d.filename));
  const paths = new Set(manifest.documents.map(d => d.sourcePath));
  const available = examples.filter(e => e.answerable && e.expectedEvidence.every(expected => expected.sourcePath ? paths.has(expected.sourcePath) : filenames.has(expected.filename)));
  for (const e of available) {
    const r = await retrieve(e.question, 64, 32000);
    assert.ok(r.passages.length <= 64);
    assert.ok(r.contextTokens <= 32000);
    for (const expected of e.expectedEvidence) assert.ok(r.passages.some(p => [p, ...(p.sources ?? [])].some(source => (expected.sourcePath ? source.sourcePath === expected.sourcePath : source.filename === expected.filename) && source.page === expected.page)), `${e.id}: expected evidence source is absent from top 64`);
  }
});
test("retrieval honours the serialized token budget and returns an empty result without terms", privateCorpus, async () => {
  const index = await loadIndex();
  const query = index.passages[0].text.slice(0, 1000);
  const ranked = await retrieve(query, 128, 32000);
  const small = await retrieve(query, 128, 2000);
  if (ranked.contextTokens > 2000) assert.ok(small.budgetLimited);
  assert.ok(small.contextTokens <= 2000);
  assert.equal(small.contextTokens, contextTokenCount(small.passages));
  const empty = await retrieve("zzqvxxnotawordd", 64, 32000);
  assert.equal(empty.totalMatches, 0);
  assert.equal(empty.passages.length, 0);
  assert.equal(contextText(small.passages), contextText(ranked.passages.slice(0, small.passages.length)));
});
