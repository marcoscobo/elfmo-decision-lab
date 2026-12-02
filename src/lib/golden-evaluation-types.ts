import type { Answer, Comparison, Usage } from "./types";
import type { GoldenDatasetSummary, GoldenQuestion } from "./golden-types";

export type GoldenJudgment = {
  correct: number;
  complete: number;
  noContradiction: number;
  usage: Usage;
  model: string;
};

export type GoldenJudge = (question: string, referenceAnswer: string, candidate: Answer) => Promise<GoldenJudgment>;
export type GoldenScores = { correct: number | null; complete: number | null; noContradiction: number | null };
export type GoldenBranchEvaluation = {
  outcome: "pass" | "fail" | "not_answered" | "error";
  scores: GoldenScores;
  accepted: boolean;
  usage: Usage;
  costUsd: number;
  elapsedMs: number;
  model: string;
  usageComplete: boolean;
  error?: string;
};

export type GoldenEvaluation = {
  comparison: Comparison;
  dataset: GoldenDatasetSummary;
  question: GoldenQuestion;
  evaluation: {
    baseline: GoldenBranchEvaluation;
    adaptive: GoldenBranchEvaluation;
    usage: Usage;
    costUsd: number;
    elapsedMs: number;
    usageComplete: boolean;
  };
  totalCostUsd: number;
  usageComplete: boolean;
  qualityMatched: boolean;
  validatedContextSavedPercent: number | null;
  validatedCostSavedPercent: number | null;
};
