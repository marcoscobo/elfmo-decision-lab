import { answerSchema, type RunInput, type Usage } from "../types";
import { GENERATION_PROMPT, SUFFICIENCY_QUESTIONS, VERIFICATION_QUESTIONS, GOLDEN_QUESTIONS, goldenInput, ProviderError, decisionInput, generationInput, verificationInput, type Provider } from "../provider";

const endpoint = "https://generativelanguage.googleapis.com/v1beta";
type RecordValue = Record<string, unknown>;
type ReportedUsage = { usage: Usage; complete: boolean };
const object = (value: unknown): RecordValue => value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const integer = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const probability = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

function decisionUsage(raw: unknown): ReportedUsage | undefined {
  const usage = object(object(raw).usage);
  const input = integer(usage.total_input_tokens), output = integer(usage.total_output_tokens), cached = integer(usage.total_cached_tokens);
  if ([input, output, cached].every(value => value === undefined)) return undefined;
  return {
    usage: { input: input ?? 0, output: output ?? 0, cached: cached ?? 0, cacheWrite: 0, calls: 1 },
    // Decision 1 generates no output tokens and currently has no context caching.
    complete: input !== undefined && (usage.total_output_tokens === undefined || output === 0) && (usage.total_cached_tokens === undefined || cached === 0),
  };
}

function generationUsage(raw: unknown): ReportedUsage | undefined {
  const usage = object(object(raw).usageMetadata);
  const prompt = integer(usage.promptTokenCount), candidates = integer(usage.candidatesTokenCount);
  const thoughts = integer(usage.thoughtsTokenCount), cached = integer(usage.cachedContentTokenCount);
  const tools = integer(usage.toolUsePromptTokenCount), total = integer(usage.totalTokenCount);
  if ([prompt, candidates, thoughts, cached, tools, total].every(value => value === undefined)) return undefined;
  const input = (prompt ?? 0) + (tools ?? 0);
  let output = (candidates ?? 0) + (thoughts ?? 0);
  let complete = prompt !== undefined && candidates !== undefined;
  // The documented total includes prompt, tool input, thoughts and candidates.
  // It can recover a missing response count without dropping billed thinking.
  if (candidates === undefined && total !== undefined && prompt !== undefined && total >= input + (thoughts ?? 0)) {
    output = total - input;
    complete = true;
  }
  for (const [name, value] of [["thoughtsTokenCount", thoughts], ["cachedContentTokenCount", cached], ["toolUsePromptTokenCount", tools], ["totalTokenCount", total]] as const) {
    if (usage[name] !== undefined && value === undefined) complete = false;
  }
  if (usage.candidatesTokenCount !== undefined && candidates === undefined) complete = false;
  if (cached !== undefined && (prompt === undefined || cached > prompt)) complete = false;
  if (total !== undefined && complete && total !== input + output) complete = false;
  return { usage: { input, output, cached: cached ?? 0, cacheWrite: 0, calls: 1 }, complete };
}

function failure(code: string, raw: unknown, reported: ReportedUsage | undefined, model: string, candidate?: string, status = 502) {
  return new ProviderError(code, status, reported?.usage, typeof object(raw).modelVersion === "string" ? String(object(raw).modelVersion) : model, candidate, reported?.complete ?? false);
}

function parseDecision<const T extends readonly string[]>(raw: unknown, names: T, model: string): { values: Record<T[number], number>; usage: Usage; model: string } {
  const reported = decisionUsage(raw), answers = object(object(raw).answers);
  const invalid = () => failure("INVALID_DECISION", raw, reported, model);
  if (object(object(raw).prompt_feedback).block_reason) throw failure("DECISION_REFUSED", raw, reported, model);
  if (!reported?.complete || Object.keys(answers).length !== names.length || names.some(name => !(name in answers))) throw invalid();
  const values: Record<string, number> = {};
  for (const name of names) {
    const answer = object(answers[name]);
    // confidence can be high for a confident "no"; the gate must use P(true).
    // The native NoulAnswer contract bounds that value to [0.01, 0.99].
    if (answer.type !== "noul" || !probability(answer.noul) || answer.noul < 0.01 || answer.noul > 0.99 || !probability(answer.confidence)) throw invalid();
    values[name] = answer.noul;
  }
  return { values: values as Record<T[number], number>, usage: reported.usage, model };
}

export function createGeminiProvider(key: string, input: RunInput, signal: AbortSignal, transport: typeof fetch = fetch): Provider {
  if (input.provider !== "google" || input.generationModel !== "gemini-3.8-flash" || input.decisionModel !== "gemini-decision-1") throw new ProviderError("INVALID_MODEL", 400);
  async function post(url: string, body: unknown, milliseconds: number, decision: boolean) {
    const response = await transport(url, { method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]), headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let raw: unknown;
    try { raw = await response.json(); }
    catch { throw new ProviderError("INVALID_RESPONSE", response.ok ? 502 : response.status); }
    if (!response.ok) throw failure("UPSTREAM_ERROR", raw, decision ? decisionUsage(raw) : generationUsage(raw), decision ? input.decisionModel : input.generationModel, undefined, response.status);
    return raw;
  }
  async function decisions(text: string, questions: typeof SUFFICIENCY_QUESTIONS | typeof VERIFICATION_QUESTIONS | typeof GOLDEN_QUESTIONS) {
    return post(`${endpoint}/decisions`, {
      model: input.decisionModel,
      input: text,
      questions: Object.fromEntries(questions.map(question => [question.name, { type: "noul", instructions: question.instructions }])),
    }, 45000, true);
  }
  return {
    async generate(run, passages) {
      if (run.provider !== input.provider || run.generationModel !== input.generationModel) throw new ProviderError("INVALID_MODEL", 400);
      const raw = await post(`${endpoint}/models/${encodeURIComponent(input.generationModel)}:generateContent`, {
        systemInstruction: { parts: [{ text: GENERATION_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: generationInput(run.query, passages) }] }],
        generationConfig: {
          maxOutputTokens: 2000,
          responseMimeType: "application/json",
          responseJsonSchema: { type: "object", properties: { answer: { type: "string" }, answered: { type: "boolean" }, citations: { type: "array", items: { type: "string" } } }, required: ["answer", "answered", "citations"], additionalProperties: false },
          thinkingConfig: { thinkingLevel: "low" },
        },
      }, 60000, false);
      const envelope = object(raw), reported = generationUsage(raw);
      const candidates = Array.isArray(envelope.candidates) ? envelope.candidates : [];
      const candidate = object(candidates[0]), content = object(candidate.content);
      const parts = Array.isArray(content.parts) ? content.parts : [];
      const text = parts.map(object).filter(part => part.thought !== true && typeof part.text === "string").map(part => part.text).join("");
      const invalid = () => failure("INVALID_GENERATION", raw, reported, input.generationModel, text || undefined);
      if (!reported?.complete || candidates.length !== 1 || candidate.finishReason !== "STOP" || object(envelope.promptFeedback).blockReason) throw invalid();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw invalid(); }
      const answer = answerSchema.safeParse(parsed);
      if (!answer.success) throw invalid();
      return { answer: answer.data, usage: reported.usage, model: typeof envelope.modelVersion === "string" ? envelope.modelVersion : input.generationModel };
    },
    async assess(query, passages) {
      const { values, ...result } = parseDecision(await decisions(decisionInput(query, passages), SUFFICIENCY_QUESTIONS), ["sufficient", "relevant"] as const, input.decisionModel);
      return { ...result, ...values };
    },
    async verify(query, passages, answer) {
      const { values, ...result } = parseDecision(await decisions(verificationInput(query, passages, answer), VERIFICATION_QUESTIONS), ["grounded", "complete", "useful"] as const, input.decisionModel);
      return { ...result, ...values };
    },
    async judgeGolden(query, referenceAnswer, candidate) {
      const { values, ...result } = parseDecision(await decisions(goldenInput(query, referenceAnswer, candidate), GOLDEN_QUESTIONS), ["correct", "complete", "noContradiction"] as const, input.decisionModel);
      return { ...result, ...values };
    },
  };
}
