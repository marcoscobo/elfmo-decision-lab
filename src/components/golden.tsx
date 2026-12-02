"use client";

import { BookOpen, Download, FlaskConical, ShieldCheck } from "lucide-react";
import type { GoldenManifest } from "@/lib/golden-types";
import type { GoldenEvaluation, GoldenBranchEvaluation } from "@/lib/golden-evaluation-types";
import type { GoldenReportRun } from "@/lib/golden-report";
import { count, money, percent } from "./results";

export function GoldenSelector({ manifest, selectedId, onSelect, onRun, disabled, canRun, error }: {
  manifest?: GoldenManifest; selectedId: string; onSelect: (id: string) => void; onRun: () => void;
  disabled: boolean; canRun: boolean; error?: string;
}) {
  const selected = manifest?.datasets.find(dataset => dataset.id === selectedId);
  return <section className="panel golden-selector"><div className="panel-heading"><div className="heading-with-icon"><ShieldCheck size={21} /><div><h2>Golden dataset evaluation</h2><p>Evaluate both RAG methods against an independent reference answer.</p></div></div><span className="subtle-tag">Reference agreement</span></div>
    <label className="field-label" htmlFor="golden-dataset">Evaluation dataset</label>
    <select id="golden-dataset" className="provider-select" value={selectedId} disabled={disabled || !manifest?.datasets.length} onChange={event => onSelect(event.target.value)}>
      {!manifest?.datasets.length && <option value="">{manifest ? "No golden datasets found" : "Loading golden datasets…"}</option>}
      {manifest?.datasets.map(dataset => <option key={dataset.id} value={dataset.id}>{dataset.name} · {dataset.questionCount} questions</option>)}
    </select>
    {selected && <p className="field-help">{selected.sourceFile} · Revision {selected.revision.slice(0, 8)} · {selected.questionCount} reference questions.</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <p className="golden-explanation">Reference answers are excluded from retrieval and answer generation. Once both methods finish, the selected decision service independently checks correctness, completeness and absence of contradictions against the reference. This adds up to two evaluation calls per question, billed separately from the two RAG paths.</p>
    {!manifest?.datasets.length && manifest && <p className="field-help">Place CSV, JSON or JSONL evaluation files in the datasets folder's <code>Goldens</code> directory, then restart the app. No reference content is added to the public repository.</p>}
    <div className="question-actions"><span>Live mode and an API key required · results remain in this tab</span><button className="button primary" disabled={!canRun || !selected || disabled} onClick={onRun}><FlaskConical size={16} />Run selected golden dataset{selected ? ` (${selected.questionCount})` : ""}</button></div>
  </section>;
}

function Verdict({ value }: { value: GoldenBranchEvaluation }) {
  const scores = Object.values(value.scores).filter((score): score is number => score !== null);
  return <span><strong className={value.accepted ? "saving" : ""}>{value.outcome.replaceAll("_", " ")}</strong><small>{scores.length === 3 ? `Lowest criterion: ${(Math.min(...scores) * 100).toFixed(1)}%` : "No complete judgment"}</small></span>;
}

export function GoldenSuiteResults({ run, onDownload, onDownloadCsv, onView, disabled }: { run: GoldenReportRun; onDownload: () => void; onDownloadCsv: () => void; onView: (result: GoldenEvaluation) => void; disabled: boolean }) {
  const baselinePassed = run.results.filter(result => result.evaluation.baseline.accepted).length;
  const adaptivePassed = run.results.filter(result => result.evaluation.adaptive.accepted).length;
  const complete = run.results.filter(result => result.usageComplete);
  const qualityPairs = run.results.filter(result => result.qualityMatched);
  const baselineCost = qualityPairs.reduce((sum, result) => sum + result.comparison.baseline.totalCostUsd, 0);
  const adaptiveCost = qualityPairs.reduce((sum, result) => sum + result.comparison.adaptive.totalCostUsd, 0);
  return <section className="golden-results"><div className="section-heading"><div><h2>Golden evaluation · {run.dataset.name}</h2><p>{run.status} · {run.results.length} of {run.expectedQuestions} comparisons received · dataset {run.dataset.revision.slice(0, 8)}</p></div><div className="export-actions"><button className="button secondary" disabled={run.status === "running"} onClick={onDownload}><Download size={16} /> Download golden HTML report</button><button className="button secondary" disabled={run.status === "running"} onClick={onDownloadCsv}><Download size={16} /> Download golden CSV report</button></div></div>
    <div className="summary-grid run-summary"><div><span>Large / adaptive reference passes</span><strong>{baselinePassed} / {adaptivePassed}</strong><small>Out of {run.results.length} received cases · {run.expectedQuestions} planned</small></div><div><span>Quality-qualified RAG cost reduction</span><strong>{percent(baselineCost ? (1 - adaptiveCost / baselineCost) * 100 : null)}</strong><small>{qualityPairs.length} pairs passed all reference checks</small></div><div><span>Additional evaluation spend</span><strong>{money(run.results.reduce((sum, result) => sum + result.evaluation.costUsd, 0))}</strong><small>{complete.length} fully reported cases · recorded spend may be partial</small></div></div>
    <div className="panel table-scroll"><table className="history-table"><thead><tr><th>Golden question</th><th>Large RAG</th><th>Adaptive RAG</th><th>RAG cost · large / adaptive</th><th>Reference judge cost</th><th /></tr></thead><tbody>{run.results.map(result => <tr key={result.comparison.id}><td><strong>{result.question.question}</strong><small>{result.question.id}</small></td><td><Verdict value={result.evaluation.baseline} /></td><td><Verdict value={result.evaluation.adaptive} /></td><td>{money(result.comparison.baseline.totalCostUsd)} / {money(result.comparison.adaptive.totalCostUsd)}{!result.usageComplete && <small>Reported amounts only · incomplete</small>}</td><td>{result.evaluation.usageComplete ? money(result.evaluation.costUsd) : "Incomplete"}</td><td><button className="text-button" disabled={disabled} onClick={() => onView(result)}>View</button></td></tr>)}</tbody></table>{!run.results.length && <p className="empty-caption">No completed cases have been received. A partial report can still record this run's status.</p>}</div>
    <p className="measurement-note">These checks measure model-judged agreement with the supplied reference, not independently proven correctness. Each criterion must meet the configured threshold. Missing, rejected and failed answers do not pass. Interrupted runs and unreported calls can leave costs incomplete. CSV uses one question per row; the last column contains full chunks separated by semicolons, with method and attempt labels.</p>
  </section>;
}

export function GoldenCaseResult({ result }: { result: GoldenEvaluation }) {
  return <section className="panel golden-case"><div className="panel-heading"><div className="heading-with-icon"><BookOpen size={19} /><div><h2>Independent golden reference check</h2><p>{result.dataset.name} · {result.question.id}</p></div></div></div><div className="golden-case-verdicts"><div><span>Large RAG</span><Verdict value={result.evaluation.baseline} /></div><div><span>Adaptive RAG</span><Verdict value={result.evaluation.adaptive} /></div></div><details className="expected-evidence"><summary>Reference answer used only after generation</summary><pre>{result.question.referenceAnswer}</pre></details><p className="trace-caption">Reference evaluation: {count(result.evaluation.usage.input)} input / {count(result.evaluation.usage.output)} output tokens · {result.evaluation.usageComplete ? money(result.evaluation.costUsd) : "Incomplete usage"}. RAG strategies: {money(result.comparison.totalCostUsd)}. Total with evaluation: {result.usageComplete ? money(result.totalCostUsd) : "Incomplete"}.</p></section>;
}
