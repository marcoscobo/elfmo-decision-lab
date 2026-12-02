import assert from "node:assert/strict";
import test from "node:test";
import { createProvider } from "../src/lib/providers";
import { defaultInput, type Passage } from "../src/lib/types";
import { providerConfigs, providerIds } from "../src/lib/models";

const passage: Passage = { id: "P1", documentId: "D1", filename: "synthetic.pdf", title: "Synthetic", collection: "test", page: 1, part: 1, text: "The demonstration unit is blue.", score: 1, tokens: 10 };
const candidate = { answer: "The unit is blue [P1].", answered: true, citations: ["P1"] };

for (const providerId of providerIds) {
  test(`${providerId}: reference judgment uses its own contract and never contaminates RAG checks`, async () => {
    const config = providerConfigs[providerId], input = { ...defaultInput, provider: providerId, generationModel: config.defaultGenerationModel, decisionModel: config.defaultDecisionModel };
    const requests: Record<string, unknown>[] = [];
    const transport: typeof fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body)); requests.push(body);
      let raw: unknown;
      if (providerId === "anthropic") {
        const names: string[] = body.output_config.format.schema.required;
        raw = { model: input.decisionModel, stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(Object.fromEntries(names.map(name => [name, 0.95]))) }] };
      } else if (providerId === "google") {
        raw = { answers: Object.fromEntries(Object.keys(body.questions).map(name => [name, { type: "noul", noul: 0.95, confidence: 0.95 }])), usage: { total_input_tokens: 100, total_output_tokens: 0 } };
      } else {
        raw = { model: input.decisionModel, answers: body.questions.map((question: { name: string }) => ({ type: "predicate", name: question.name, probability: 0.95 })), usage: { input_tokens: 100, output_tokens: 0 } };
      }
      return new Response(JSON.stringify(raw), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const provider = createProvider("fictional-key", input, new AbortController().signal, transport);
    await provider.assess("What colour is the unit?", [passage]);
    await provider.verify("What colour is the unit?", [passage], candidate);
    assert.ok(provider.judgeGolden);
    const reference = "PRIVATE_SYNTHETIC_GOLDEN_REFERENCE blue, not red.";
    const result = await provider.judgeGolden("What colour is the unit?", reference, candidate);
    assert.equal(result.correct, 0.95); assert.equal(result.complete, 0.95); assert.equal(result.noContradiction, 0.95);
    assert.equal(result.usage.calls, 1);
    assert.equal(result.usage.output, providerId === "anthropic" ? 30 : 0);
    assert.equal(requests.length, 3);
    assert.ok(!JSON.stringify(requests.slice(0, 2)).includes(reference));
    assert.ok(JSON.stringify(requests[2]).includes(reference));
    assert.ok(JSON.stringify(requests[2]).includes(candidate.answer));
  });
}
