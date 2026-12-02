import { randomUUID } from "node:crypto";
import { addUsage, zeroUsage, type Branch, type Comparison, type Preview, type Retrieval, type RunInput, type Passage, type Step, type GenerationAttempt, type AnswerVerification, type Usage, type StopReason } from "./types";
import { retrieve, ladder, contextTokenCount, tokens } from "./rag";
import { cost, inputCost, PRICING_DATE } from "./pricing";
import { providerConfigs } from "./models";
import { sufficient, verified, validCitations, PROTOCOL } from "./policy";
import { GENERATION_PROMPT, generationInput, decisionInput, SUFFICIENCY_QUESTIONS, ProviderError, publicError, type Provider } from "./provider";

export async function preview(input: RunInput, retrieval?: Retrieval): Promise<Preview> {
  const r = retrieval ?? await retrieve(input.query, input.maxN, input.maxContextTokens);
  let cumulative = 0;
  const levels = ladder(input.initialN, r.passages.length).map(n => {
    const selected = r.passages.slice(0, n);
    cumulative += inputCost(tokens(decisionInput(input.query, selected)) + tokens(JSON.stringify(SUFFICIENCY_QUESTIONS)), input.decisionModel, true);
    return { n, contextTokens: contextTokenCount(selected), generatorInputOnlyUsd: inputCost(tokens(GENERATION_PROMPT) + tokens(generationInput(input.query, selected)), input.generationModel), cumulativeDecisionInputOnlyUsd: cumulative };
  });
  return { mode: "preview", input, retrieval: r, ladder: levels, pricingDate: PRICING_DATE, protocol: PROTOCOL };
}
const newBranch = (): Branch => ({ outcome: "no_evidence", answer: "No matching passages were found in the index.", passages: [], contextTokens: 0, generatorContextTokens: 0, finalContextTokens: 0, generatorCalled: false, generationUsage: zeroUsage(), decisionUsage: zeroUsage(), sufficiencyUsage: zeroUsage(), verificationUsage: zeroUsage(), generationCostUsd: 0, decisionCostUsd: 0, sufficiencyCostUsd: 0, verificationCostUsd: 0, totalCostUsd: 0, elapsedMs: 0, citationsValid: false, steps: [], attempts: [], stopReason: "empty", usageComplete: true });
const elapsed = (started: number) => Math.round(performance.now() - started);
function failedCall(error: unknown): { usage: Usage; usageComplete: boolean; model?: string } {
  return error instanceof ProviderError && error.usage
    ? { usage: error.usage, usageComplete: error.usageComplete, model: error.model }
    : { usage: { ...zeroUsage(), calls: 1 }, usageComplete: false };
}
function probability(value: number) { return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null; }
export async function compare(input: RunInput, provider: Provider, suppliedRetrieval?: Retrieval): Promise<Comparison> {
  const start = performance.now(); const r = suppliedRetrieval ?? await retrieve(input.query, input.maxN, input.maxContextTokens);
  const rankedPool = r.passages.slice(0, input.maxN);
  const limitReason = (): StopReason => r.budgetLimited ? "context_limit" : rankedPool.length >= input.maxN ? "max_n" : "exhausted";
  function recordDecision(branch: Branch, phase: "sufficiency" | "verification", usage: Usage, costUsd: number, usageComplete: boolean) {
    branch.decisionUsage = addUsage(branch.decisionUsage, usage); branch.decisionCostUsd += costUsd;
    if (phase === "sufficiency") { branch.sufficiencyUsage = addUsage(branch.sufficiencyUsage, usage); branch.sufficiencyCostUsd += costUsd; }
    else { branch.verificationUsage = addUsage(branch.verificationUsage, usage); branch.verificationCostUsd += costUsd; }
    branch.usageComplete &&= usageComplete;
  }
  async function assess(branch: Branch, passages: Passage[]): Promise<Step> {
    const started = performance.now();
    const step: Step = { n: passages.length, passages, contextTokens: contextTokenCount(passages), sufficient: null, relevant: null, accepted: false, usage: zeroUsage(), costUsd: 0, elapsedMs: 0, model: input.decisionModel, usageComplete: true };
    let reported = false;
    try {
      const result = await provider.assess(input.query, passages);
      step.usage = result.usage; step.model = result.model; reported = true;
      step.sufficient = probability(result.sufficient); step.relevant = probability(result.relevant);
      step.accepted = sufficient(result, input.threshold);
    } catch (error) {
      if (!reported) { const failure = failedCall(error); step.usage = failure.usage; step.usageComplete = failure.usageComplete; step.model = failure.model ?? step.model; }
      step.error = publicError(error);
    }
    step.costUsd = cost(step.usage, input.decisionModel, true); step.elapsedMs = elapsed(started);
    recordDecision(branch, "sufficiency", step.usage, step.costUsd, step.usageComplete);
    branch.steps.push(step); return step;
  }
  async function generate(branch: Branch, passages: Passage[]): Promise<GenerationAttempt> {
    const started = performance.now(); const contextTokens = contextTokenCount(passages);
    const attempt: GenerationAttempt = { n: passages.length, passages, contextTokens, candidate: null, usage: zeroUsage(), costUsd: 0, elapsedMs: 0, model: input.generationModel, citationsValid: false, accepted: false, outcome: "error", verification: null, usageComplete: true };
    branch.passages = passages; branch.contextTokens = contextTokens; branch.generatorCalled = true;
    branch.generatorContextTokens += contextTokens;
    try {
      const result = await provider.generate(input, passages);
      attempt.usage = result.usage; attempt.model = result.model; attempt.candidate = result.answer; attempt.rawCandidate = JSON.stringify(result.answer);
      attempt.citationsValid = validCitations(result.answer.citations, passages, result.answer.answer);
      attempt.outcome = result.answer.answered ? "rejected" : "abstained";
      branch.actualModel = result.model;
    } catch (error) {
      const failure = failedCall(error); attempt.usage = failure.usage; attempt.usageComplete = failure.usageComplete; attempt.model = failure.model ?? attempt.model;
      if (error instanceof ProviderError) attempt.rawCandidate = error.rawCandidate;
      attempt.error = publicError(error);
    }
    attempt.costUsd = cost(attempt.usage, input.generationModel); attempt.elapsedMs = elapsed(started);
    branch.generationUsage = addUsage(branch.generationUsage, attempt.usage); branch.generationCostUsd += attempt.costUsd;
    branch.usageComplete &&= attempt.usageComplete; branch.attempts.push(attempt); return attempt;
  }
  async function verify(branch: Branch, attempt: GenerationAttempt): Promise<AnswerVerification> {
    const started = performance.now();
    const check: AnswerVerification = { grounded: null, complete: null, useful: null, accepted: false, usage: zeroUsage(), costUsd: 0, elapsedMs: 0, model: input.decisionModel, usageComplete: true };
    let reported = false;
    try {
      // Check exactly the candidate and context from this generation, never baseline output or a larger pool.
      const result = await provider.verify(input.query, attempt.passages, attempt.candidate!);
      check.usage = result.usage; check.model = result.model; reported = true;
      check.grounded = probability(result.grounded); check.complete = probability(result.complete); check.useful = probability(result.useful);
      check.accepted = verified(result, input.threshold) && attempt.candidate!.answered && attempt.citationsValid;
    } catch (error) {
      if (!reported) { const failure = failedCall(error); check.usage = failure.usage; check.usageComplete = failure.usageComplete; check.model = failure.model ?? check.model; }
      check.error = publicError(error);
    }
    check.costUsd = cost(check.usage, input.decisionModel, true); check.elapsedMs = elapsed(started);
    recordDecision(branch, "verification", check.usage, check.costUsd, check.usageComplete);
    attempt.verification = check; attempt.usageComplete &&= check.usageComplete;
    attempt.accepted = check.accepted;
    attempt.outcome = check.error ? "error" : check.accepted ? "accepted" : attempt.candidate!.answered ? "rejected" : "abstained";
    return check;
  }
  function publish(branch: Branch, attempt: GenerationAttempt) {
    branch.outcome = "answer"; branch.answer = attempt.candidate!.answer;
    branch.passages = attempt.passages; branch.contextTokens = attempt.contextTokens; branch.finalContextTokens = attempt.contextTokens;
    branch.citationsValid = attempt.citationsValid; attempt.accepted = true; attempt.outcome = "accepted";
  }
  function fail(branch: Branch, message: string) {
    branch.outcome = "error"; branch.stopReason = "provider_error"; branch.error = message; branch.answer = message;
  }
  function finish(branch: Branch, started: number) {
    branch.elapsedMs = elapsed(started); branch.totalCostUsd = branch.generationCostUsd + branch.decisionCostUsd; return branch;
  }
  function emptyContext(branch: Branch) {
    if (!rankedPool.length && r.budgetLimited) {
      branch.stopReason = "context_limit";
      branch.answer = "Matching evidence exists, but no retrieved passage fits the context budget. No model was called.";
    }
  }
  async function baselinePath() {
    const branch = newBranch(); const started = performance.now();
    emptyContext(branch);
    if (rankedPool.length) {
      branch.stopReason = limitReason(); const attempt = await generate(branch, rankedPool);
      if (attempt.error) fail(branch, attempt.error);
      else if (attempt.candidate!.answered && attempt.citationsValid) publish(branch, attempt);
      else { branch.outcome = attempt.candidate!.answered ? "unverified" : "no_evidence"; branch.answer = attempt.candidate!.answer; }
    }
    return finish(branch, started);
  }
  async function adaptivePath() {
    const branch = newBranch(); const started = performance.now();
    emptyContext(branch);
    for (const n of ladder(input.initialN, rankedPool.length)) {
      const passages = rankedPool.slice(0, n); branch.passages = passages; branch.contextTokens = contextTokenCount(passages);
      const step = await assess(branch, passages);
      if (step.error) { fail(branch, step.error); break; }
      if (step.accepted) {
        const attempt = await generate(branch, passages);
        if (attempt.error) { fail(branch, attempt.error); break; }
        const check = await verify(branch, attempt);
        if (check.error) { fail(branch, check.error); break; }
        if (check.accepted) { publish(branch, attempt); branch.stopReason = "sufficient"; break; }
      }
      if (n === rankedPool.length) {
        branch.stopReason = limitReason(); branch.outcome = branch.attempts.length ? "unverified" : "no_evidence";
        branch.answer = branch.attempts.length
          ? "No candidate answer passed all evidence, completeness, usefulness and citation checks before the retrieval limit was reached. Rejected candidates are retained in the attempt history, not approved as answers."
          : "The retrieved evidence did not reach the sufficiency threshold before the retrieval limit was reached. No answer was generated from that context.";
      }
    }
    return finish(branch, started);
  }
  // The branches share ranking and generation instructions, never answers or decisions.
  const [baseline, adaptive] = await Promise.all([baselinePath(), adaptivePath()]);
  const comparable = baseline.outcome === "answer" && adaptive.outcome === "answer" && baseline.usageComplete && adaptive.usageComplete;
  return { mode: "live", id: randomUUID(), timestamp: new Date().toISOString(), input, baseline, adaptive, retrieval: { totalMatches: r.totalMatches, contextTokens: r.contextTokens, budgetLimited: r.budgetLimited, revision: r.revision, searchMs: r.searchMs }, contextSavedPercent: comparable && baseline.generatorContextTokens > 0 ? (1 - adaptive.generatorContextTokens / baseline.generatorContextTokens) * 100 : null, costSavedPercent: comparable && baseline.totalCostUsd > 0 ? (1 - adaptive.totalCostUsd / baseline.totalCostUsd) * 100 : null, totalCostUsd: baseline.totalCostUsd + adaptive.totalCostUsd, pricingDate: PRICING_DATE, protocol: PROTOCOL, provider: `${providerConfigs[input.provider].label} · ${providerConfigs[input.provider].decisionService}`, elapsedMs: elapsed(start) };
}
