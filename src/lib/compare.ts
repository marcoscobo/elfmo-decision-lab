import { randomUUID } from "node:crypto";
import { addUsage, zeroUsage, type Branch, type Comparison, type Preview, type Retrieval, type RunInput, type Passage } from "./types";
import { retrieve, ladder, contextTokenCount, tokens } from "./rag";
import { cost, inputCost, PRICING_DATE } from "./pricing";
import { sufficient, validCitations, PROTOCOL } from "./policy";
import { GENERATION_PROMPT, generationInput, decisionInput, SUFFICIENCY_QUESTIONS, publicError, type Provider } from "./provider";

export async function preview(input: RunInput, retrieval?: Retrieval): Promise<Preview> {
  const r = retrieval ?? await retrieve(input.query, input.maxN, input.maxContextTokens);
  let cumulative = 0;
  const levels = ladder(input.initialN, r.passages.length).map(n => {
    const selected = r.passages.slice(0, n);
    cumulative += inputCost(tokens(decisionInput(input.query, selected)) + tokens(JSON.stringify(SUFFICIENCY_QUESTIONS)), "gpt-6-luna", true);
    return { n, contextTokens: contextTokenCount(selected), generatorInputOnlyUsd: inputCost(tokens(GENERATION_PROMPT) + tokens(generationInput(input.query, selected)), input.generationModel), cumulativeDecisionInputOnlyUsd: cumulative };
  });
  return { mode: "preview", input, retrieval: r, ladder: levels, pricingDate: PRICING_DATE, protocol: PROTOCOL };
}
const newBranch = (): Branch => ({ outcome: "no_evidence", answer: "No matching passages were found in the index.", passages: [], contextTokens: 0, generatorCalled: false, generationUsage: zeroUsage(), decisionUsage: zeroUsage(), generationCostUsd: 0, decisionCostUsd: 0, totalCostUsd: 0, elapsedMs: 0, citationsValid: false, steps: [], stopReason: "empty", usageComplete: true });
export async function compare(input: RunInput, provider: Provider, suppliedRetrieval?: Retrieval): Promise<Comparison> {
  const start = performance.now(); const r = suppliedRetrieval ?? await retrieve(input.query, input.maxN, input.maxContextTokens);
  async function generate(branch: Branch, passages: Passage[]) {
    branch.passages = passages; branch.contextTokens = contextTokenCount(passages); branch.generatorCalled = true;
    try {
      const result = await provider.generate(input, passages);
      branch.generationUsage = result.usage; branch.actualModel = result.model;
      branch.generationCostUsd = cost(result.usage, input.generationModel);
      branch.answer = result.answer.answer;
      branch.citationsValid = validCitations(result.answer.citations, passages, result.answer.answer);
      branch.outcome = !result.answer.answered ? "no_evidence" : branch.citationsValid ? "answer" : "unverified";
    } catch (error) { branch.outcome = "error"; branch.error = publicError(error); branch.answer = branch.error; branch.usageComplete = false; branch.generationUsage.calls = 1; }
  }
  async function baselinePath() {
    const branch = newBranch(); const started = performance.now();
    if (r.passages.length) { branch.stopReason = r.budgetLimited ? "context_limit" : r.passages.length >= input.maxN ? "max_n" : "exhausted"; await generate(branch, r.passages); }
    branch.elapsedMs = Math.round(performance.now() - started); branch.totalCostUsd = branch.generationCostUsd; return branch;
  }
  async function adaptivePath() {
    const branch = newBranch(); const started = performance.now();
    for (const n of ladder(input.initialN, r.passages.length)) {
      const passages = r.passages.slice(0, n); branch.passages = passages; branch.contextTokens = contextTokenCount(passages);
      const stepStart = performance.now(); let decisionRecorded = false;
      try {
        const decision = await provider.assess(input.query, passages);
        branch.decisionUsage = addUsage(branch.decisionUsage, decision.usage); decisionRecorded = true;
        const stepCost = cost(decision.usage, "gpt-6-luna", true); branch.decisionCostUsd += stepCost;
        branch.steps.push({ n, contextTokens: branch.contextTokens, sufficient: decision.sufficient, relevant: decision.relevant, usage: decision.usage, costUsd: stepCost, elapsedMs: Math.round(performance.now() - stepStart), model: decision.model });
        if (sufficient(decision, input.threshold)) { branch.stopReason = "sufficient"; await generate(branch, passages); break; }
        if (n === r.passages.length) {
          branch.stopReason = r.budgetLimited ? "context_limit" : n >= input.maxN ? "max_n" : "exhausted";
          branch.outcome = "no_evidence"; branch.answer = "The retrieved evidence did not reach the sufficiency threshold before the retrieval limit was reached. No answer was generated from that context.";
        }
      } catch (error) {
        branch.outcome = "error"; branch.stopReason = "provider_error"; branch.usageComplete = false;
        branch.error = publicError(error); branch.answer = branch.error; if (!decisionRecorded) branch.decisionUsage.calls += 1; break;
      }
    }
    branch.elapsedMs = Math.round(performance.now() - started); branch.totalCostUsd = branch.generationCostUsd + branch.decisionCostUsd; return branch;
  }
  // Two independent generations, with the same model and instructions. Only the context differs.
  const [baseline, adaptive] = await Promise.all([baselinePath(), adaptivePath()]);
  const complete = baseline.usageComplete && adaptive.usageComplete;
  return { mode: "live", id: randomUUID(), timestamp: new Date().toISOString(), input, baseline, adaptive, retrieval: { totalMatches: r.totalMatches, contextTokens: r.contextTokens, budgetLimited: r.budgetLimited, revision: r.revision, searchMs: r.searchMs }, contextSavedPercent: adaptive.generatorCalled && baseline.generatorCalled && baseline.contextTokens ? (1 - adaptive.contextTokens / baseline.contextTokens) * 100 : null, costSavedPercent: complete && baseline.totalCostUsd > 0 ? (1 - adaptive.totalCostUsd / baseline.totalCostUsd) * 100 : null, totalCostUsd: baseline.totalCostUsd + adaptive.totalCostUsd, pricingDate: PRICING_DATE, protocol: PROTOCOL, provider: "OpenAI Decisions (Jev-style sufficiency)", elapsedMs: Math.round(performance.now() - start) };
}
