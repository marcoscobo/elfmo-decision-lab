import { addUsage, zeroUsage, type Answer, type Branch, type Comparison } from "./types";
import type { GoldenQuestionContext } from "./golden-types";
import type { GoldenBranchEvaluation, GoldenEvaluation, GoldenJudge } from "./golden-evaluation-types";
import { cost } from "./pricing";
import { ProviderError, publicError } from "./provider";

const elapsed = (started: number) => Math.round(performance.now() - started);
const validScore = (value: number): boolean => Number.isFinite(value) && value >= 0 && value <= 1;

/** Evaluate only completed method outputs. Reference answers never enter the RAG workflow. */
export async function evaluateGoldenCase(comparison: Comparison, context: GoldenQuestionContext, judge: GoldenJudge): Promise<GoldenEvaluation> {
  if (comparison.input.query !== context.question.question) throw Error("GOLDEN_QUESTION_MISMATCH");
  const started = performance.now();
  const { question } = context;
  const { threshold, decisionModel } = comparison.input;

  async function evaluateBranch(branch: Branch): Promise<GoldenBranchEvaluation> {
    const branchStarted = performance.now();
    const result: GoldenBranchEvaluation = {
      outcome: "not_answered", scores: { correct: null, complete: null, noContradiction: null },
      accepted: false, usage: zeroUsage(), costUsd: 0, elapsedMs: 0,
      model: decisionModel, usageComplete: true,
    };
    // Rejected candidates and provider errors are not published answers to grade.
    if (branch.outcome !== "answer") return result;

    const publishedAttempt = [...branch.attempts].reverse().find(attempt => attempt.accepted && attempt.candidate);
    const candidate: Answer = {
      answer: branch.answer,
      answered: true,
      citations: publishedAttempt?.candidate?.citations.slice() ?? [],
    };
    let reported = false;
    try {
      const judgment = await judge(question.question, question.referenceAnswer, candidate);
      result.usage = judgment.usage; result.model = judgment.model; reported = true;
      const values = [judgment.correct, judgment.complete, judgment.noContradiction];
      result.scores = {
        correct: validScore(judgment.correct) ? judgment.correct : null,
        complete: validScore(judgment.complete) ? judgment.complete : null,
        noContradiction: validScore(judgment.noContradiction) ? judgment.noContradiction : null,
      };
      if (!values.every(validScore)) throw Error("INVALID_GOLDEN_JUDGMENT");
      result.accepted = values.every(value => value >= threshold);
      result.outcome = result.accepted ? "pass" : "fail";
    } catch (error) {
      if (!reported) {
        if (error instanceof ProviderError && error.usage) {
          result.usage = error.usage; result.model = error.model ?? decisionModel;
          result.usageComplete = error.usageComplete;
        } else {
          result.usage = { ...zeroUsage(), calls: 1 };
          result.usageComplete = false;
        }
      }
      result.outcome = "error"; result.accepted = false; result.error = publicError(error);
    }
    result.costUsd = cost(result.usage, decisionModel, true);
    result.elapsedMs = elapsed(branchStarted);
    return result;
  }

  const [baseline, adaptive] = await Promise.all([evaluateBranch(comparison.baseline), evaluateBranch(comparison.adaptive)]);
  const evaluationUsageComplete = baseline.usageComplete && adaptive.usageComplete;
  const methodUsageComplete = comparison.baseline.usageComplete && comparison.adaptive.usageComplete;
  const qualityMatched = baseline.accepted && adaptive.accepted && methodUsageComplete && evaluationUsageComplete;
  const evaluationCost = baseline.costUsd + adaptive.costUsd;
  return {
    comparison, dataset: context.dataset, question,
    evaluation: {
      baseline, adaptive, usage: addUsage(baseline.usage, adaptive.usage), costUsd: evaluationCost,
      elapsedMs: elapsed(started), usageComplete: evaluationUsageComplete,
    },
    totalCostUsd: comparison.totalCostUsd + evaluationCost,
    usageComplete: methodUsageComplete && evaluationUsageComplete,
    qualityMatched,
    validatedContextSavedPercent: qualityMatched && comparison.baseline.generatorContextTokens > 0
      ? (1 - comparison.adaptive.generatorContextTokens / comparison.baseline.generatorContextTokens) * 100 : null,
    validatedCostSavedPercent: qualityMatched && comparison.baseline.totalCostUsd > 0
      ? (1 - comparison.adaptive.totalCostUsd / comparison.baseline.totalCostUsd) * 100 : null,
  };
}
