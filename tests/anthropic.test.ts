import assert from "node:assert/strict";
import test from "node:test";
import { createAnthropicProvider } from "../src/lib/providers/anthropic";
import { ProviderError } from "../src/lib/provider";
import { defaultInput, type Passage, type RunInput } from "../src/lib/types";

const input: RunInput = { ...defaultInput, mode: "live", provider: "anthropic", generationModel: "claude-sonnet-5-5", decisionModel: "claude-haiku-5-5", query: "What is the demonstration operating limit?" };
const passage: Passage = { id: "TEST-1", documentId: "TEST", filename: "synthetic.pdf", title: "Synthetic data", collection: "test", page: 1, part: 1, text: "The demonstration unit's operating limit is 120.", score: 1, tokens: 30 };
const answer = { answer: "The operating limit is 120 [TEST-1].", answered: true, citations: ["TEST-1"] };
const rawMessage = (value: unknown, model = "claude-haiku-5-5", patch: Record<string, unknown> = {}) => ({ model, type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(value) }], usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 }, ...patch });
const response = (raw: unknown, status = 200) => Response.json(raw, { status });
const signal = () => new AbortController().signal;

test("Anthropic uses native Messages authentication, model-specific thinking and uncached structured output", async () => {
  const requests: { url: string; request: RequestInit; body: Record<string, unknown> }[] = [];
  const transport: typeof fetch = async (url, request) => {
    const body = JSON.parse(String(request?.body));
    requests.push({ url: String(url), request: request!, body });
    return response(rawMessage(body.model === "claude-sonnet-5-5" ? answer : { sufficient: 0.9, relevant: 0.95 }, body.model));
  };
  const provider = createAnthropicProvider("synthetic-anthropic-key", input, signal(), transport);
  const generated = await provider.generate(input, [passage]);
  const gate = await provider.assess(input.query, [passage]);
  assert.deepEqual(generated.answer, answer);
  assert.equal(generated.model, "claude-sonnet-5-5");
  assert.deepEqual(generated.usage, { input: 140, output: 20, cached: 30, cacheWrite: 10, calls: 1 });
  assert.equal(gate.sufficient, 0.9);
  assert.equal(gate.relevant, 0.95);
  assert.equal(gate.usage.output, 20, "LLM judge output is retained for billing");
  for (const { url, request, body } of requests) {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(request.method, "POST");
    assert.equal(request.cache, "no-store");
    assert.equal(request.redirect, "error");
    assert.equal(new Headers(request.headers).get("authorization"), "Bearer synthetic-anthropic-key");
    assert.equal(new Headers(request.headers).get("anthropic-version"), "2026-10-21");
    assert.equal(body.service_tier, "standard_only");
    assert.equal(body.speed, "standard");
    assert.equal(body.stream, false);
    assert.ok(!JSON.stringify(body).includes("cache_control"));
    assert.ok(!JSON.stringify(body).includes("synthetic-anthropic-key"));
    assert.ok(!("temperature" in body));
    assert.ok(!("tools" in body));
    assert.ok(String((body.messages as { content: string }[])[0].content).includes(passage.text));
    const config = body.output_config as { effort: string; format: { type: string; schema: { additionalProperties: boolean } } };
    assert.equal(config.effort, "low");
    assert.equal(config.format.type, "json_schema");
    assert.equal(config.format.schema.additionalProperties, false);
  }
  assert.deepEqual(requests[0].body.thinking, { type: "between_tools" });
  assert.deepEqual(requests[1].body.thinking, { type: "disabled" });
  assert.equal(requests[0].body.max_tokens, 2000);
  assert.equal(requests[1].body.max_tokens, 256);
  assert.match(String(requests[1].body.system), /generated judgments, not calibrated decision probabilities/);
});

test("Anthropic verification receives exactly its candidate/context and validates all three scores", async () => {
  const wrong: Passage = { ...passage, id: "DO-NOT-SEND", text: "Unrelated baseline evidence." };
  const transport: typeof fetch = async (_url, request) => {
    const body = JSON.parse(String(request?.body));
    assert.equal(body.model, "claude-haiku-5-5");
    const content = body.messages[0].content;
    assert.ok(content.includes(passage.text));
    assert.ok(content.includes(JSON.stringify(answer)));
    assert.ok(!content.includes(wrong.text));
    assert.deepEqual(body.output_config.format.schema.required, ["grounded", "complete", "useful"]);
    return response(rawMessage({ grounded: 0.99, complete: 0.7, useful: 0.8 }));
  };
  const checked = await createAnthropicProvider("synthetic-key", input, signal(), transport).verify(input.query, [passage], answer);
  assert.deepEqual({ grounded: checked.grounded, complete: checked.complete, useful: checked.useful }, { grounded: 0.99, complete: 0.7, useful: 0.8 });
  assert.equal(checked.usage.input, 140);
  assert.equal(checked.usage.output, 20);
});

test("Anthropic refusals, truncation, malformed JSON and invalid scores fail closed and retain reported usage", async () => {
  const cases = [
    rawMessage({ sufficient: 0.99, relevant: 0.99 }, undefined, { stop_reason: "refusal" }),
    rawMessage({ sufficient: 0.99, relevant: 0.99 }, undefined, { stop_reason: "max_tokens" }),
    rawMessage({ sufficient: 1.01, relevant: 0.99 }),
    rawMessage({ sufficient: 0.99 }),
    rawMessage({ sufficient: "0.99", relevant: 0.99 }),
    rawMessage({ sufficient: 0.99, relevant: 0.99, unrequested: 0.99 }),
    rawMessage({}, undefined, { content: [{ type: "text", text: "not JSON" }] }),
    rawMessage({}, undefined, { content: [{ type: "tool_use", name: "unexpected", input: {} }] }),
  ];
  for (const raw of cases) {
    const provider = createAnthropicProvider("synthetic-key", input, signal(), async () => response(raw));
    await assert.rejects(() => provider.assess(input.query, [passage]), error => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.usage?.input, 140);
      assert.equal(error.usage?.output, 20);
      assert.equal(error.usageComplete, true);
      assert.equal(error.rawCandidate, undefined);
      return true;
    });
  }
});

test("Anthropic generation preserves malformed candidate text and billed refusal usage", async () => {
  const text = "Malformed candidate </script> [TEST-1]";
  for (const stopReason of ["end_turn", "refusal", "max_tokens"]) {
    const raw = rawMessage({}, "claude-sonnet-5-5", { stop_reason: stopReason, content: [{ type: "text", text }] });
    const provider = createAnthropicProvider("synthetic-key", input, signal(), async () => response(raw));
    await assert.rejects(() => provider.generate(input, [passage]), error => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.rawCandidate, text);
      assert.equal(error.model, "claude-sonnet-5-5");
      assert.equal(error.usage?.input, 140);
      assert.equal(error.usage?.output, 20);
      return true;
    });
  }
});

test("Anthropic missing/partial usage never succeeds or erases valid reported token counters", async () => {
  const usages: unknown[] = [undefined, {}, { input_tokens: 25 }, { output_tokens: 9 }, { input_tokens: 25, output_tokens: 9, cache_read_input_tokens: -1 }];
  for (const usage of usages) {
    const raw = rawMessage({ sufficient: 0.99, relevant: 0.99 }, undefined, { usage });
    const provider = createAnthropicProvider("synthetic-key", input, signal(), async () => response(raw));
    await assert.rejects(() => provider.assess(input.query, [passage]), error => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.usageComplete, false);
      if (usage && "input_tokens" in (usage as object)) assert.equal(error.usage?.input, 25);
      if (usage && "output_tokens" in (usage as object)) assert.equal(error.usage?.output, 9);
      return true;
    });
  }
});

test("Anthropic transport errors do not retry or reveal the key, request or upstream body", async () => {
  let calls = 0;
  const provider = createAnthropicProvider("synthetic-secret-never-returned", input, signal(), async () => {
    calls++;
    return response({ error: { message: "synthetic-secret-never-returned request contents" } }, 401);
  });
  await assert.rejects(() => provider.generate(input, [passage]), error => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.status, 401);
    assert.equal(error.usageComplete, false);
    assert.ok(!JSON.stringify(error).includes("synthetic-secret-never-returned"));
    assert.equal(error.rawCandidate, undefined);
    return true;
  });
  assert.equal(calls, 1);
});

test("Anthropic allows Haiku answers and rejects mismatched provider/models before any request", async () => {
  let calls = 0;
  const transport: typeof fetch = async () => { calls++; return response(rawMessage(answer)); };
  const haikuInput = { ...input, generationModel: "claude-haiku-5-5" as const };
  const generated = await createAnthropicProvider("synthetic-key", haikuInput, signal(), transport).generate(haikuInput, [passage]);
  assert.deepEqual(generated.answer, answer);
  assert.equal(calls, 1);
  assert.throws(() => createAnthropicProvider("synthetic-key", { ...input, generationModel: "gpt-6-sol" }, signal(), transport), ProviderError);
  assert.throws(() => createAnthropicProvider("synthetic-key", { ...input, provider: "openai" }, signal(), transport), ProviderError);
  assert.equal(calls, 1);
});

test("Anthropic invalid envelopes and HTTP failures preserve only known usage and do not retry", async () => {
  const fixtures = [
    { make: () => response(rawMessage({}, undefined, { error: { message: "Rate limited" } }), 429), status: 429, reported: true },
    { make: () => response(null), status: 502, reported: false },
    { make: () => new Response("upstream secret body must not enter the error", { status: 503 }), status: 503, reported: false },
    { make: () => response(rawMessage({ sufficient: 0.99, relevant: 0.99 }, undefined, { model: undefined })), status: 502, reported: true },
  ];
  for (const fixture of fixtures) {
    let calls = 0;
    const provider = createAnthropicProvider("synthetic-key", input, signal(), async () => { calls++; return fixture.make(); });
    await assert.rejects(() => provider.assess(input.query, [passage]), error => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.status, fixture.status);
      assert.equal(error.usageComplete, fixture.reported);
      assert.equal(error.usage?.input, fixture.reported ? 140 : undefined);
      assert.ok(!JSON.stringify(error).includes("upstream secret body"));
      return true;
    });
    assert.equal(calls, 1);
  }
});
