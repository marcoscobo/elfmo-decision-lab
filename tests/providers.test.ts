import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/lib/compare";
import { createProvider } from "../src/lib/providers";
import { providerConfigs, providerIds } from "../src/lib/models";
import { cost } from "../src/lib/pricing";
import { defaultInput, inputSchema, type Passage, type RunInput, type Usage } from "../src/lib/types";
import type { Provider } from "../src/lib/provider";

const usage = (input: number, output: number): Usage => ({ input, output, cached: 0, cacheWrite: 0, calls: 1 });
const passage: Passage = { id: "P1", documentId: "D1", filename: "synthetic.pdf", title: "Synthetic", collection: "test", page: 1, part: 1, text: "The demonstration unit is blue.", score: 1, tokens: 10 };
function selection(provider: RunInput["provider"]): RunInput {
  const config = providerConfigs[provider];
  return { ...defaultInput, mode: "live", query: "What colour is the demonstration unit?", provider, generationModel: config.defaultGenerationModel, decisionModel: config.defaultDecisionModel };
}

test("provider selection validates every model pairing and retains legacy OpenAI requests", () => {
  const { provider, decisionModel, ...legacy } = defaultInput;
  const parsed = inputSchema.parse({ ...legacy, query: "A valid question?" });
  assert.equal(parsed.provider, "openai"); assert.equal(parsed.decisionModel, "gpt-6-luna");
  for (const id of providerIds) {
    assert.ok(inputSchema.safeParse(selection(id)).success);
    assert.equal(inputSchema.parse({ ...selection(id), decisionModel: undefined }).decisionModel, providerConfigs[id].defaultDecisionModel);
  }
  assert.equal(inputSchema.safeParse({ ...selection("anthropic"), generationModel: "gpt-6-sol" }).success, false);
  assert.equal(inputSchema.safeParse({ ...selection("google"), decisionModel: "gpt-6-luna" }).success, false);
  assert.equal(inputSchema.safeParse({ ...selection("openai"), provider: "https://untrusted.invalid" }).success, false);
});

test("router rejects mixed-provider requests before a credential reaches any transport", () => {
  let calls = 0;
  const transport: typeof fetch = async () => { calls++; throw Error("No network permitted"); };
  assert.throws(() => createProvider("fictional-key", { ...selection("anthropic"), decisionModel: "gemini-decision-1" }, new AbortController().signal, transport));
  assert.throws(() => createProvider("fictional-key", { ...selection("google"), provider: "invalid" } as unknown as RunInput, new AbortController().signal, transport));
  for (const id of providerIds) assert.ok(createProvider("fictional-key", selection(id), new AbortController().signal, transport));
  assert.equal(calls, 0);
});

test("native decision output is free while Anthropic judge output is charged", () => {
  assert.equal(cost(usage(1000000, 1000000), "gpt-6-luna", true), 0.1);
  assert.equal(cost(usage(1000000, 1000000), "gemini-decision-1", true), 0.1);
  assert.equal(cost(usage(1000, 1000000), "claude-haiku-5-5", true), 0.5001);
  assert.equal(cost(usage(100001, 1000000), "claude-haiku-5-5", true), 2.5500005);
  assert.equal(cost({ ...usage(1000000, 0), cached: 200000, cacheWrite: 100000 }, "claude-sonnet-5-5"), 1.67);
});

test("Gemini generation applies its announced date-dependent Standard price schedule", () => {
  const u = { ...usage(1000000, 1000000), cached: 100000 };
  assert.equal(cost(u, "gemini-3.8-flash", false, new Date("2026-12-31T12:00:00Z")), 4.4325);
  assert.equal(cost(u, "gemini-3.8-flash", false, new Date("2027-01-01T00:00:00Z")), 8.865);
});

test("comparison prices all evidence and verification calls with the selected provider model", async () => {
  for (const id of providerIds) {
    const input = selection(id), gateUsage = usage(150, id === "anthropic" ? 20 : 0), generationUsage = usage(500, 60);
    const provider: Provider = {
      async generate(_input, selected) { return { answer: { answer: `It is blue [${selected[0].id}].`, answered: true, citations: [selected[0].id] }, usage: generationUsage, model: input.generationModel }; },
      async assess() { return { sufficient: 0.99, relevant: 0.99, usage: gateUsage, model: input.decisionModel }; },
      async verify() { return { grounded: 0.99, complete: 0.99, useful: 0.99, usage: gateUsage, model: input.decisionModel }; },
    };
    const result = await compare(input, provider, { passages: [passage], totalMatches: 1, contextTokens: 10, budgetLimited: false, revision: "synthetic", searchMs: 1 });
    assert.equal(result.baseline.decisionUsage.calls, 0);
    assert.equal(result.adaptive.decisionUsage.calls, 2);
    assert.equal(result.adaptive.decisionCostUsd, 2 * cost(gateUsage, input.decisionModel, true));
    assert.equal(result.adaptive.generationCostUsd, cost(generationUsage, input.generationModel));
    assert.ok(result.provider.includes(providerConfigs[id].label));
    assert.equal(result.input.decisionModel, input.decisionModel);
    assert.equal(result.baseline.outcome, "answer"); assert.equal(result.adaptive.outcome, "answer");
  }
});
