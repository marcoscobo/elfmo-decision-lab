import type { GoldenBranchEvaluation, GoldenEvaluation } from "./golden-evaluation-types";
import type { GoldenReportRun } from "./golden-report";
import type { ReportMetadata } from "./report";
import { addUsage, type Branch, type Comparison, type Passage, type Usage } from "./types";

type Cell = string | number | boolean | null | undefined;
type Row = Record<string, Cell>;

/** RFC 4180 fields; text formulas stay inert when opened in a spreadsheet. */
function cell(value: Cell): string {
  let text = typeof value === "number" ? Number.isFinite(value) ? String(value) : "" : String(value ?? "");
  if (typeof value === "string" && /^[\s\uFEFF]*[=+\-@]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function serialize(rows: Row[], headers: string[]): string {
  return `\uFEFF${[headers, ...rows.map(row => headers.map(header => row[header]))].map(row => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

function usageFields(prefix: string, value: Usage, cost: number): Row {
  return {
    [`${prefix}_calls`]: value.calls,
    [`${prefix}_input_tokens`]: value.input,
    [`${prefix}_output_tokens`]: value.output,
    [`${prefix}_cache_read_tokens`]: value.cached,
    [`${prefix}_cache_write_tokens`]: value.cacheWrite,
    [`${prefix}_recorded_cost_usd`]: cost,
  };
}

function branchFields(prefix: string, branch: Branch): Row {
  return {
    [`${prefix}_outcome`]: branch.outcome,
    [`${prefix}_answer`]: branch.answer,
    [`${prefix}_error`]: branch.error,
    [`${prefix}_stop_reason`]: branch.stopReason,
    [`${prefix}_usage_complete`]: branch.usageComplete,
    [`${prefix}_answer_model`]: branch.actualModel,
    [`${prefix}_generator_called`]: branch.generatorCalled,
    [`${prefix}_final_n`]: branch.generatorCalled ? branch.passages.length : null,
    [`${prefix}_generation_attempts`]: branch.attempts.length,
    [`${prefix}_sufficiency_checks`]: branch.steps.length,
    [`${prefix}_all_generation_context_tokens`]: branch.generatorContextTokens,
    [`${prefix}_final_answer_context_tokens`]: branch.finalContextTokens,
    [`${prefix}_sufficiency_context_tokens`]: branch.steps.reduce((sum, step) => sum + step.contextTokens, 0),
    [`${prefix}_verification_context_tokens`]: branch.attempts.reduce((sum, attempt) => sum + (attempt.verification ? attempt.contextTokens : 0), 0),
    ...usageFields(`${prefix}_generation`, branch.generationUsage, branch.generationCostUsd),
    ...usageFields(`${prefix}_sufficiency`, branch.sufficiencyUsage, branch.sufficiencyCostUsd),
    ...usageFields(`${prefix}_verification`, branch.verificationUsage, branch.verificationCostUsd),
    ...usageFields(`${prefix}_total`, addUsage(branch.generationUsage, branch.sufficiencyUsage, branch.verificationUsage), branch.totalCostUsd),
  };
}

/** One archive entry per exact chunk and method, with every recorded use attached. */
function chunksUsed(comparison: Comparison): string {
  const entries: string[] = [];
  for (const [method, branch] of [["Fixed large RAG", comparison.baseline], ["Adaptive RAG", comparison.adaptive]] as const) {
    const chunks = new Map<string, { passage: Passage; uses: string[] }>();
    function record(passages: Passage[], use: string) {
      for (const passage of passages) {
        // Explicit fields avoid exporting unknown properties such as credentials.
        const key = JSON.stringify([passage.id, passage.documentId, passage.filename, passage.sourcePath, passage.page, passage.part, passage.lineStart, passage.lineEnd, passage.text]);
        const entry = chunks.get(key) ?? { passage, uses: [] };
        if (!entry.uses.includes(use)) entry.uses.push(use);
        chunks.set(key, entry);
      }
    }
    branch.steps.forEach((step, index) => record(step.passages, `sufficiency check ${index + 1} (N=${step.n})`));
    branch.attempts.forEach((attempt, index) => {
      record(attempt.passages, `generation attempt ${index + 1} (N=${attempt.n}, ${attempt.outcome})`);
      if (attempt.verification) record(attempt.passages, `answer verification ${index + 1}`);
    });
    if (branch.generatorCalled && !branch.attempts.length) record(branch.passages, "answer generation (attempt details unavailable)");
    for (const { passage, uses } of chunks.values()) {
      const location = passage.lineStart !== undefined ? `lines ${passage.lineStart}${passage.lineEnd !== undefined ? `–${passage.lineEnd}` : ""}` : `page ${passage.page}`;
      entries.push(`[${method} | ${uses.join(" / ")} | chunk ${passage.id} | ${passage.sourcePath ?? passage.filename} | ${location} | part ${passage.part}]\n${passage.text}`);
    }
  }
  return entries.join(";\n\n");
}

function comparisonFields(result: Comparison, review?: string): Row {
  const comparable = result.baseline.outcome === "answer" && result.adaptive.outcome === "answer"
    && result.baseline.usageComplete && result.adaptive.usageComplete;
  return {
    comparison_id: result.id, timestamp: result.timestamp, question: result.input.query,
    human_review: review ?? "Not reviewed", protocol: result.protocol,
    provider: result.input.provider, generation_model: result.input.generationModel,
    decision_model: result.input.decisionModel, corpus_revision: result.retrieval.revision,
    pricing_date: result.pricingDate, initial_n: result.input.initialN,
    maximum_n: result.input.maxN, maximum_context_tokens: result.input.maxContextTokens,
    decision_threshold: result.input.threshold,
    ...branchFields("large_rag", result.baseline), ...branchFields("adaptive_rag", result.adaptive),
    ungraded_context_saved_percent: comparable ? result.contextSavedPercent : null,
    ungraded_rag_cost_saved_percent: comparable ? result.costSavedPercent : null,
    rag_recorded_cost_usd: result.totalCostUsd,
    rag_usage_complete: result.baseline.usageComplete && result.adaptive.usageComplete,
  };
}

function suiteFields(metadata: ReportMetadata, count: number): Row {
  return {
    suite_id: metadata.suiteId, suite_status: metadata.status ?? "complete",
    suite_started_at: metadata.startedAt, expected_questions: metadata.expectedQuestions ?? count,
    received_questions: count,
  };
}

/** One row per recorded question; missing questions are never invented. */
export function exportCsvReport(results: Comparison[], reviews: Record<string, string> = {}, metadata: ReportMetadata = {}): string {
  const rows = results.map(result => ({ ...suiteFields(metadata, results.length), ...comparisonFields(result, reviews[result.id]), chunks_used: chunksUsed(result) }));
  const headers = rows.length ? Object.keys(rows[0]) : [...Object.keys(suiteFields(metadata, 0)), "comparison_id", "question", "large_rag_answer", "adaptive_rag_answer", "chunks_used"];
  return serialize(rows, headers);
}

function judgeFields(prefix: string, judge: GoldenBranchEvaluation): Row {
  return {
    [`${prefix}_reference_outcome`]: judge.outcome,
    [`${prefix}_reference_accepted`]: judge.accepted,
    [`${prefix}_reference_correctness`]: judge.scores.correct,
    [`${prefix}_reference_completeness`]: judge.scores.complete,
    [`${prefix}_reference_no_contradiction`]: judge.scores.noContradiction,
    [`${prefix}_reference_judge_model`]: judge.model,
    [`${prefix}_reference_usage_complete`]: judge.usageComplete,
    [`${prefix}_reference_error`]: judge.error,
    ...usageFields(`${prefix}_reference_judge`, judge.usage, judge.costUsd),
  };
}

function goldenFields(result: GoldenEvaluation, run: GoldenReportRun): Row {
  const qualified = result.dataset.id === run.dataset.id && result.dataset.revision === run.dataset.revision
    && result.qualityMatched && result.usageComplete && result.evaluation.usageComplete
    && result.comparison.baseline.outcome === "answer" && result.comparison.adaptive.outcome === "answer"
    && result.comparison.baseline.usageComplete && result.comparison.adaptive.usageComplete
    && [result.evaluation.baseline, result.evaluation.adaptive].every(judge => judge.outcome === "pass" && judge.accepted && judge.usageComplete);
  return {
    dataset_id: result.dataset.id, dataset_name: result.dataset.name, dataset_revision: result.dataset.revision,
    golden_question_id: result.question.id, reference_answer: result.question.referenceAnswer,
    ...judgeFields("large_rag", result.evaluation.baseline), ...judgeFields("adaptive_rag", result.evaluation.adaptive),
    quality_matched_with_complete_usage: qualified,
    quality_qualified_context_saved_percent: qualified ? result.validatedContextSavedPercent : null,
    quality_qualified_rag_cost_saved_percent: qualified ? result.validatedCostSavedPercent : null,
    ...usageFields("golden_judging_total", result.evaluation.usage, result.evaluation.costUsd),
    golden_judging_usage_complete: result.evaluation.usageComplete,
    benchmark_recorded_cost_usd_including_judging: result.totalCostUsd,
    benchmark_usage_complete: result.usageComplete,
  };
}

/** References and evidence are private data; judging stays separate from RAG savings. */
export function exportGoldenCsvReport(run: GoldenReportRun, reviews: Record<string, string> = {}): string {
  const metadata: ReportMetadata = { suiteId: run.id, startedAt: run.startedAt, expectedQuestions: run.expectedQuestions, status: run.status };
  const rows = run.results.map(result => ({ ...suiteFields(metadata, run.results.length), suite_error: run.error,
    ...comparisonFields(result.comparison, reviews[result.comparison.id]), ...goldenFields(result, run), chunks_used: chunksUsed(result.comparison) }));
  const headers = rows.length ? Object.keys(rows[0]) : [...Object.keys(suiteFields(metadata, 0)), "suite_error", "question", "reference_answer", "large_rag_answer", "adaptive_rag_answer", "chunks_used"];
  return serialize(rows, headers);
}
