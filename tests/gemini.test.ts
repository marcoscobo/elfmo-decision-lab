import assert from "node:assert/strict";
import test from "node:test";
import { createGeminiProvider } from "../src/lib/providers/gemini";
import { ProviderError, GENERATION_PROMPT } from "../src/lib/provider";
import { defaultInput, type RunInput, type Passage } from "../src/lib/types";

const configuration = (): RunInput => ({ ...defaultInput, mode: "live", provider: "google", generationModel: "gemini-3.8-flash", decisionModel: "gemini-decision-1", query: "What colour is the fictional test unit's status indicator?" });
const passages: Passage[] = [1, 2, 3].map(number => ({ id: `TEST-p${number}`, documentId: "TEST", filename: "fictional-manual.pdf", title: "Synthetic test manual", page: number, part: 1, collection: "test", text: `The fictional test indicator ${number} is blue.`, score: 1, tokens: 10 }));
const answer = { answer: "The indicator is blue [TEST-p1].", answered: true, citations: ["TEST-p1"] };
const controller = () => new AbortController().signal;
const generated = (patch: Record<string, unknown> = {}) => ({
  modelVersion: "gemini-3.8-flash-001",
  candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: JSON.stringify(answer) }] } }],
  usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 21, thoughtsTokenCount: 7, cachedContentTokenCount: 30, totalTokenCount: 151 },
  ...patch,
});
const decisions = (names: string[], patch: Record<string, unknown> = {}) => ({
  answers: Object.fromEntries(names.map(name => [name, { type: "noul", noul: 0.97, confidence: 0.97 }])),
  usage: { total_input_tokens: 51, total_output_tokens: 0, total_tokens: 51 },
  ...patch,
});

test("Gemini uses the native decision endpoint, question map, separate exact contexts and header-only key", async () => {
  const requests: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  const transport: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), init: init ?? {}, body });
    return Response.json(String(url).endsWith("/decisions") ? decisions(Object.keys(body.questions)) : generated());
  };
  const api = createGeminiProvider("synthetic-key-not-a-credential", configuration(), controller(), transport);
  const gate = await api.assess(configuration().query, passages.slice(0, 1));
  const result = await api.generate(configuration(), passages);
  const verification = await api.verify(configuration().query, passages.slice(0, 2), answer);
  assert.equal(gate.sufficient, 0.97);
  assert.equal(gate.relevant, 0.97);
  assert.equal(gate.model, "gemini-decision-1");
  assert.deepEqual(gate.usage, { input: 51, output: 0, cached: 0, cacheWrite: 0, calls: 1 });
  assert.deepEqual(result.answer, answer);
  assert.equal(result.model, "gemini-3.8-flash-001");
  assert.deepEqual(result.usage, { input: 123, output: 28, cached: 30, cacheWrite: 0, calls: 1 });
  assert.equal(verification.grounded, 0.97);
  assert.equal(verification.complete, 0.97);
  assert.equal(verification.useful, 0.97);
  assert.equal(requests[0].url, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(requests[1].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.deepEqual(Object.keys(requests[0].body.questions as object), ["sufficient", "relevant"]);
  assert.deepEqual(Object.keys(requests[2].body.questions as object), ["grounded", "complete", "useful"]);
  for (const request of requests) {
    assert.equal(new Headers(request.init.headers).get("x-goog-api-key"), "synthetic-key-not-a-credential");
    assert.equal(request.init.method, "POST");
    assert.equal(request.init.cache, "no-store");
    assert.equal(request.init.redirect, "error");
    assert.ok(request.init.signal);
    assert.ok(!JSON.stringify(request.body).includes("synthetic-key-not-a-credential"));
    assert.ok(!request.url.includes("key="));
    assert.ok(!("cachedContent" in request.body));
    assert.ok(!("tools" in request.body));
  }
  assert.equal(requests[0].body.model, "gemini-decision-1");
  assert.ok(String(requests[0].body.input).includes("TEST-p1"));
  assert.ok(!String(requests[0].body.input).includes("TEST-p2"));
  assert.ok(String(requests[2].body.input).includes("TEST-p2"));
  assert.ok(!String(requests[2].body.input).includes("TEST-p3"));
  assert.ok(String(requests[2].body.input).includes(JSON.stringify(answer)));
  const body = requests[1].body as { systemInstruction: { parts: { text: string }[] }; contents: { parts: { text: string }[] }[]; generationConfig: { responseMimeType: string; maxOutputTokens: number; thinkingConfig: { thinkingLevel: string }; responseJsonSchema: { required: string[] } } };
  assert.equal(body.systemInstruction.parts[0].text, GENERATION_PROMPT);
  assert.ok(body.contents[0].parts[0].text.includes("TEST-p3"));
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.equal(body.generationConfig.maxOutputTokens, 2000);
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "low");
  assert.deepEqual(body.generationConfig.responseJsonSchema.required, ["answer", "answered", "citations"]);
});

test("Gemini gates use yes probability rather than confidence in a no answer", async () => {
  const transport: typeof fetch = async () => Response.json(decisions(["sufficient", "relevant"], { answers: { sufficient: { type: "noul", noul: 0.03, confidence: 0.97 }, relevant: { type: "noul", noul: 0.98, confidence: 0.98 } } }));
  const result = await createGeminiProvider("synthetic-test-key", configuration(), controller(), transport).assess(configuration().query, passages);
  assert.equal(result.sufficient, 0.03);
  assert.equal(result.relevant, 0.98);
});

test("Gemini rejects missing, extra, wrong-type or invalid decision answers while retaining usage", async () => {
  const valid = decisions(["sufficient", "relevant"]);
  for (const raw of [
    { ...valid, answers: {} },
    decisions(["sufficient", "relevant", "unexpected"]),
    { ...valid, answers: { ...valid.answers, sufficient: { type: "choice", noul: 0.98, confidence: 0.98 } } },
    { ...valid, answers: { ...valid.answers, sufficient: { type: "noul", noul: 1.2, confidence: 0.98 } } },
    { ...valid, answers: { ...valid.answers, sufficient: { type: "noul", noul: 0.98 } } },
    { ...valid, answers: { ...valid.answers, sufficient: { type: "refusal" } } },
  ]) {
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(raw));
    await assert.rejects(api.assess(configuration().query, passages), error => error instanceof ProviderError && error.code === "INVALID_DECISION" && error.usage?.input === 51 && error.usageComplete);
  }
});

test("Gemini decision partial or impossible usage cannot approve a check", async () => {
  for (const patch of [
    { usage: undefined },
    { usage: { total_output_tokens: 0 } },
    { usage: { total_input_tokens: 8, total_output_tokens: 2 } },
    { usage: { total_input_tokens: 8, total_output_tokens: 0, total_cached_tokens: 4 } },
  ]) {
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(decisions(["sufficient", "relevant"], patch)));
    await assert.rejects(api.assess(configuration().query, passages), error => error instanceof ProviderError && error.code === "INVALID_DECISION" && !error.usageComplete);
  }
});

test("Gemini native decision input-policy blocks never approve evidence and retain usage", async () => {
  for (const answers of [{}, decisions(["sufficient", "relevant"]).answers]) {
    const raw = decisions(["sufficient", "relevant"], { answers, prompt_feedback: { block_reason: "safety" } });
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(raw));
    await assert.rejects(api.assess(configuration().query, passages), error => error instanceof ProviderError && error.code === "DECISION_REFUSED" && error.usage?.input === 51 && error.usageComplete);
  }
});

test("Gemini retains billed thinking, cached input and raw malformed or truncated candidate output", async () => {
  const rawText = "not the requested JSON answer";
  for (const raw of [
    generated({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: rawText }] } }] }),
    generated({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: rawText }] } }] }),
    generated({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"wrong":"schema"}' }] } }] }),
  ]) {
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(raw));
    await assert.rejects(api.generate(configuration(), passages), error => error instanceof ProviderError && error.code === "INVALID_GENERATION" && error.usage?.output === 28 && error.usage.cached === 30 && error.usageComplete && Boolean(error.rawCandidate));
  }
});

test("Gemini blocked or refused answers fail closed without losing reported billable tokens", async () => {
  for (const raw of [
    generated({ candidates: [], promptFeedback: { blockReason: "SAFETY" } }),
    generated({ candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] }),
  ]) {
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(raw));
    await assert.rejects(api.generate(configuration(), passages), error => error instanceof ProviderError && error.usage?.input === 123 && error.usage?.output === 28 && error.usageComplete);
  }
});

test("Gemini counts thought output from documented totals and ignores thought summaries in candidate JSON", async () => {
  const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(generated({
    candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "A synthetic thought summary, not answer JSON." }, { text: JSON.stringify(answer) }] } }],
    usageMetadata: { promptTokenCount: 100, thoughtsTokenCount: 5, totalTokenCount: 130 },
  })));
  const result = await api.generate(configuration(), passages);
  assert.equal(result.usage.output, 30);
  assert.deepEqual(result.answer, answer);
});

test("Gemini partially reported or inconsistent generation usage remains incomplete", async () => {
  for (const usageMetadata of [
    { promptTokenCount: 42, thoughtsTokenCount: 9 },
    { candidatesTokenCount: 12, thoughtsTokenCount: 3 },
    { promptTokenCount: 42, candidatesTokenCount: 12, totalTokenCount: 60 },
    { promptTokenCount: 42, candidatesTokenCount: 12, thoughtsTokenCount: "unknown" },
  ]) {
    const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json(generated({ usageMetadata })));
    await assert.rejects(api.generate(configuration(), passages), error => error instanceof ProviderError && Boolean(error.usage) && !error.usageComplete);
  }
});

test("Gemini HTTP errors preserve status and never expose upstream bodies or credentials", async () => {
  const api = createGeminiProvider("synthetic-test-key", configuration(), controller(), async () => Response.json({ error: { message: "private upstream details" } }, { status: 403 }));
  await assert.rejects(api.assess(configuration().query, passages), error => error instanceof ProviderError && error.status === 403 && !error.message.includes("private") && !error.message.includes("synthetic-test-key"));
});

test("Gemini rejects cross-provider configuration before any network call", () => {
  assert.throws(() => createGeminiProvider("synthetic-test-key", { ...configuration(), provider: "openai" }, controller()), error => error instanceof ProviderError && error.code === "INVALID_MODEL");
});
