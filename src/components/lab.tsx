"use client";

import { useEffect, useRef, useState } from "react";
import { Beaker, BookOpen, Check, ChevronDown, ChevronRight, Download, Eye, EyeOff, FlaskConical, GitBranch, History, Info, KeyRound, Layers3, LoaderCircle, LockKeyhole, Menu, Play, Settings2, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import { providerConfigs, providerIds, type ProviderId, type DecisionModel } from "@/lib/models";
import { examples } from "@/lib/scenarios";
import { defaultInput, type Comparison, type CorpusManifest, type Preview, type RunInput } from "@/lib/types";
import { EmptyResults, LiveResults, RetrievalPreview, money, count, percent } from "./results";
import type { GoldenManifest } from "@/lib/golden-types";
import type { GoldenEvaluation } from "@/lib/golden-evaluation-types";
import type { GoldenReportRun } from "@/lib/golden-report";
import { GoldenSelector, GoldenSuiteResults, GoldenCaseResult } from "./golden";
import { Info as InfoPage } from "./info";

type SuiteRun = { id: string; startedAt: string; expectedQuestions: number; status: "running" | "complete" | "cancelled" | "failed"; results: Comparison[] };
type Tab = "compare" | "info" | "connection" | "history";
const navigation = [{ id: "compare", label: "Compare RAG", icon: Layers3 }, { id: "history", label: "Test results", icon: History }, { id: "info", label: "How it works", icon: GitBranch }, { id: "connection", label: "AI connection", icon: KeyRound }] as const;
function download(value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a"); link.href = url; link.download = `elfmo-rag-comparison-${new Date().toISOString().slice(0, 10)}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function downloadHtml(results: Comparison[], reviews: Record<string, string>, suite?: SuiteRun) {
  const { exportHtmlReport } = await import("@/lib/report");
  const html = exportHtmlReport(results, reviews, suite ? { title: "ELFMo question-suite report", suiteId: suite.id, startedAt: suite.startedAt, expectedQuestions: suite.expectedQuestions, completedQuestions: suite.results.length, status: suite.status } : { title: "ELFMo comparison report" });
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = `elfmo-rag-report-${new Date().toISOString().slice(0, 10)}.html`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function downloadGolden(run: GoldenReportRun, reviews: Record<string, string>) {
  const { exportGoldenHtmlReport } = await import("@/lib/golden-report");
  const html = exportGoldenHtmlReport(run, reviews);
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = `elfmo-golden-report-${new Date().toISOString().slice(0, 10)}.html`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function saveCsv(csv: string, name: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function downloadCsv(results: Comparison[], reviews: Record<string, string>, suite?: SuiteRun) {
  const { exportCsvReport } = await import("@/lib/csv-report");
  saveCsv(exportCsvReport(results, reviews, suite ? { suiteId: suite.id, startedAt: suite.startedAt, expectedQuestions: suite.expectedQuestions, status: suite.status } : {}), "elfmo-rag-report");
}
async function downloadGoldenCsv(run: GoldenReportRun, reviews: Record<string, string>) {
  const { exportGoldenCsvReport } = await import("@/lib/csv-report");
  saveCsv(exportGoldenCsvReport(run, reviews), "elfmo-golden-report");
}
function examplesForManifest(manifest: CorpusManifest) {
  return examples.filter(item => !item.answerable || item.expectedEvidence.every(evidence => manifest.documents.some(document => document.filename === evidence.filename || document.filename.endsWith(`/${evidence.filename}`) || document.filename === evidence.filename.replace(/^Siemens\//i, ""))));
}
function Logo() { return <div className="brand"><div className="brand-mark"><span /><span /><span /></div><div><strong>ELFMo<span> / </span></strong><small>DECISION LAB</small></div></div>; }
export function Lab() {
  const [tab, setTab] = useState<Tab>("compare");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [input, setInput] = useState<RunInput>({ ...defaultInput, query: examples[0].question });
  const [manifest, setManifest] = useState<CorpusManifest>();
  const [goldenManifest, setGoldenManifest] = useState<GoldenManifest>();
  const [selectedGoldenId, setSelectedGoldenId] = useState("");
  const [goldenError, setGoldenError] = useState("");
  const [lastGoldenRun, setLastGoldenRun] = useState<GoldenReportRun>();
  const [selectedGoldenResult, setSelectedGoldenResult] = useState<GoldenEvaluation>();
  const [indexError, setIndexError] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [connection, setConnection] = useState<{ kind: "success" | "error" | "saved"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ current: number; total: number; title: string }>();
  const [result, setResult] = useState<Comparison | Preview>();
  const [history, setHistory] = useState<Comparison[]>([]);
  const [lastSuite, setLastSuite] = useState<SuiteRun>();
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const aborter = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const providerConfig = providerConfigs[input.provider];
  const availableExamples = manifest ? examplesForManifest(manifest) : examples;
  const example = availableExamples.find(item => item.question === input.query);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/corpus", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error("The prebuilt index is unavailable. Rebuild the document index before running comparisons.");
      const corpus = await response.json() as CorpusManifest;
      setManifest(corpus);
      setInput(old => old.query === examples[0].question ? { ...old, query: examplesForManifest(corpus).find(item => item.answerable)?.question ?? "" } : old);
    }).catch(problem => { if (!controller.signal.aborted) setIndexError(problem.message); });
    fetch("/api/golden", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error("Golden datasets are unavailable. Rebuild the private golden archive and restart the app.");
      const datasets = await response.json() as GoldenManifest;
      setGoldenManifest(datasets); setSelectedGoldenId(old => old || datasets.datasets[0]?.id || "");
    }).catch(problem => { if (!controller.signal.aborted) setGoldenError(problem.message); });
    return () => controller.abort();
  }, []);
  function navigate(next: Tab) { setTab(next); setMobileMenu(false); window.scrollTo({ top: 0, behavior: "instant" }); }
  function change(patch: Partial<RunInput>) { setInput(old => ({ ...old, ...patch })); setResult(undefined); setError(""); }
  function forgetKey() { setApiKey(""); setKeyDraft(""); setShowKey(false); setConnection(null); }
  function selectProvider(provider: ProviderId) {
    if (busy || testing || provider === input.provider) return;
    forgetKey();
    const config = providerConfigs[provider];
    change({ provider, generationModel: config.defaultGenerationModel, decisionModel: config.defaultDecisionModel });
  }
  function viewRun(run: Comparison) {
    if (busy || testing) return;
    if (run.input.provider !== input.provider) forgetKey();
    setSelectedGoldenResult(lastGoldenRun?.results.find(item => item.comparison.id === run.id));
    setResult(run); setInput(run.input); navigate("compare");
    setTimeout(() => resultRef.current?.scrollIntoView({ block: "start" }), 100);
  }
  async function run(suite = false) {
    setError("");
    if (input.mode === "live" && !apiKey) { setError("Add your API key to run a live comparison."); navigate("connection"); return; }
    if (input.initialN > input.maxN) { setError("Initial N must be no greater than maximum N."); return; }
    const controller = new AbortController(); aborter.current = controller; setBusy(true); setResult(undefined);
    const questions = suite ? availableExamples.map(e => ({ query: e.question, title: e.title })) : [{ query: input.query, title: "Your question" }];
    const suiteId = suite ? crypto.randomUUID() : undefined;
    if (suiteId) setLastSuite({ id: suiteId, startedAt: new Date().toISOString(), expectedQuestions: questions.length, status: "running", results: [] });
    let suiteStatus: SuiteRun["status"] = "complete";
    try {
      for (let i = 0; i < questions.length; i++) {
        if (controller.signal.aborted) break;
        setProgress({ current: i + 1, total: questions.length, title: questions[i].title });
        const response = await fetch("/api/compare", { method: "POST", headers: { "Content-Type": "application/json", ...(input.mode === "live" ? { Authorization: `Bearer ${apiKey}` } : {}) }, body: JSON.stringify({ ...input, query: questions[i].query }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(260000)]) });
        const data = await response.json();
        if (!response.ok) throw Error(data.error ?? "The comparison could not be completed.");
        if (controller.signal.aborted) break;
        const completed = data as Comparison | Preview;
        setResult(completed);
        if (completed.mode === "live") {
          setHistory(old => [completed, ...old].slice(0, 100));
          if (suiteId) setLastSuite(old => old?.id === suiteId ? { ...old, results: [...old.results, completed] } : old);
        }
      }
      if (!controller.signal.aborted) {
        if (suite) navigate("history");
        else setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
      }
    } catch (problem) {
      suiteStatus = controller.signal.aborted ? "cancelled" : "failed";
      setError(controller.signal.aborted ? "Run cancelled. Calls already received by the provider may still incur charges; partial usage may be missing." : problem instanceof Error && /timeout/i.test(problem.name) ? "The request timed out. Reported costs may be incomplete." : problem instanceof Error ? problem.message : "Could not connect to the application.");
    } finally { if (suiteId) { setLastSuite(old => old?.id === suiteId ? { ...old, status: controller.signal.aborted ? "cancelled" : suiteStatus } : old); navigate("history"); } setBusy(false); setProgress(undefined); aborter.current = null; }
  }
  async function runGolden() {
    setError("");
    const selected = goldenManifest?.datasets.find(dataset => dataset.id === selectedGoldenId);
    if (!selected) return;
    if (!apiKey) { setError("Add your API key before running the golden evaluation."); navigate("connection"); return; }
    if (input.initialN > input.maxN) { setError("Initial N must be no greater than maximum N."); return; }
    const { questions, ...dataset } = selected;
    const id = crypto.randomUUID(), controller = new AbortController();
    aborter.current = controller; setBusy(true); setResult(undefined); setSelectedGoldenResult(undefined);
    setLastGoldenRun({ id, dataset, startedAt: new Date().toISOString(), status: "running", expectedQuestions: questions.length, results: [], input: { ...input, mode: "live", query: "" } });
    let status: GoldenReportRun["status"] = "complete", failure: string | undefined;
    try {
      for (let index = 0; index < questions.length; index++) {
        if (controller.signal.aborted) break;
        const question = questions[index];
        setProgress({ current: index + 1, total: questions.length, title: question.question });
        const response = await fetch("/api/golden/compare", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ datasetId: dataset.id, datasetRevision: dataset.revision, questionId: question.id, input: { ...input, mode: "live", query: question.question } }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(260000)]) });
        const data = await response.json();
        if (!response.ok) throw Error(data.error ?? "The golden evaluation could not be completed.");
        const completed = data as GoldenEvaluation;
        setLastGoldenRun(old => old?.id === id ? { ...old, results: [...old.results, completed] } : old);
        setHistory(old => [completed.comparison, ...old].slice(0, 100));
        setResult(completed.comparison); setSelectedGoldenResult(completed);
      }
    } catch (problem) {
      status = controller.signal.aborted ? "cancelled" : "failed";
      failure = controller.signal.aborted ? "Golden evaluation cancelled. Calls already received by the provider may be billable and their usage may be missing." : problem instanceof Error && /timeout/i.test(problem.name) ? "A golden evaluation request timed out. Reported costs may be incomplete." : problem instanceof Error ? problem.message : "Could not complete the golden evaluation.";
      setError(failure);
    } finally {
      setLastGoldenRun(old => old?.id === id ? { ...old, status: controller.signal.aborted ? "cancelled" : status, error: failure } : old);
      setBusy(false); setProgress(undefined); aborter.current = null; navigate("history");
    }
  }
  async function testConnection() {
    const key = keyDraft.trim() || apiKey; setTesting(true); setConnection(null);
    try {
      const response = await fetch("/api/connection", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify({ provider: input.provider, generationModel: input.generationModel, decisionModel: input.decisionModel }), signal: AbortSignal.timeout(85000) });
      const data = await response.json(); if (!response.ok) throw Error(data.error ?? "Could not verify access.");
      setApiKey(key); setKeyDraft(key); setConnection({ kind: "success", text: `${providerConfig.label} verified (${data.generationModel} + ${data.decisionModel}): ${data.usage.calls} calls, ${count(data.usage.input + data.usage.output)} reported tokens, estimated ${money(data.costUsd)}.` });
    } catch (problem) { setConnection({ kind: "error", text: problem instanceof Error && /timeout/i.test(problem.name) ? "The connection test timed out." : problem instanceof Error ? problem.message : "Could not verify the connection." }); }
    finally { setTesting(false); }
  }
  const completeRuns = history.filter(r => r.baseline.usageComplete && r.adaptive.usageComplete);
  const baselineTotal = completeRuns.reduce((sum, r) => sum + r.baseline.totalCostUsd, 0);
  const adaptiveTotal = completeRuns.reduce((sum, r) => sum + r.adaptive.totalCostUsd, 0);
  const comparable = completeRuns.filter(r => r.baseline.outcome === "answer" && r.adaptive.outcome === "answer");
  const comparableBaselineCost = comparable.reduce((sum, r) => sum + r.baseline.totalCostUsd, 0);
  const comparableAdaptiveCost = comparable.reduce((sum, r) => sum + r.adaptive.totalCostUsd, 0);
  const largeContext = comparable.reduce((sum, r) => sum + r.baseline.generatorContextTokens, 0);
  const smallContext = comparable.reduce((sum, r) => sum + r.adaptive.generatorContextTokens, 0);
  return <div className="app-shell"><a className="skip-link" href="#main">Skip to content</a>
    <aside className={`sidebar ${mobileMenu ? "open" : ""}`}><Logo /><span className="workspace-label">HACKATHON WORKSPACE</span><nav aria-label="Main navigation">{navigation.map(item => <button key={item.id} className={tab === item.id ? "nav-item active" : "nav-item"} aria-current={tab === item.id ? "page" : undefined} onClick={() => navigate(item.id)}><item.icon size={19} /><span>{item.label}</span>{item.id === "history" && history.length > 0 && <b>{history.length}</b>}</button>)}</nav><div className="sidebar-note"><Beaker size={23} strokeWidth={1.4} /><strong>Less context.<br />Better economics?</strong><p>Measure the whole path.<br />Review the answer.</p><span>ELFMo · RAG EXPERIMENT</span></div><button className="sidebar-connection" onClick={() => navigate("connection")}><span className="lock-tile"><LockKeyhole size={17} /></span><span><strong>{apiKey ? "Key set for this tab" : "Your key, your session"}</strong><small>{apiKey ? "Live comparison available" : "Connect an AI provider for live tests"}</small></span><ChevronRight size={15} /></button></aside>
    {mobileMenu && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileMenu(false)} />}
    <div className="main-shell"><header className="topbar"><div className="breadcrumb"><button className="mobile-menu icon-button" aria-label="Open navigation" onClick={() => setMobileMenu(true)}><Menu size={21} /></button><span>Laboratory</span><ChevronRight size={13} /><strong>{navigation.find(n => n.id === tab)?.label}</strong></div><div className="topbar-right"><span className="session-label"><LockKeyhole size={13} /> RAG experiment</span><span className="avatar">EL</span></div></header>
      <main id="main" className="main-content">
        {busy && tab !== "compare" && <div className="running-banner" role="status"><LoaderCircle className="spin" size={17} /><span>Running {progress?.current}/{progress?.total}: {progress?.title}</span><button className="text-button" onClick={() => aborter.current?.abort()}>Cancel</button></div>}
        {(error || indexError) && <div className="error-banner" role="alert"><Info size={17} /><span>{error || indexError}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError("")}><X size={15} /></button></div>}
        {tab === "compare" && <>
          <div className="hero"><div><div className="section-eyebrow"><FlaskConical size={15} /> RETRIEVE LESS. MEASURE MORE.</div><h1>One question.<br /><span>Two ways to find enough.</span></h1><p className="page-intro">Can a small decision model reduce the context and cost of RAG?<br className="desktop-break" /> Compare adaptive retrieval with a large context on real documents.</p></div><div className="hero-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-tile tile-question"><BookOpen size={23} /></div><div className="art-line" /><div className="art-tile tile-check"><ShieldCheck size={29} /></div><div className="art-label">RETRIEVE · DECIDE · EXPAND</div></div></div>
          <div className="corpus-strip"><span className="corpus-icon"><BookOpen size={20} /></span><div><strong>{manifest ? `${manifest.documentCount} indexed documents` : "Loading prebuilt index…"}</strong><small>{manifest ? `${count(manifest.pageCount)} PDF pages · ${count(manifest.passageCount)} passages · local BM25 retrieval` : "Technical manuals and building details"}</small></div><span className="subtle-tag">{manifest ? `Revision ${manifest.revision.slice(0, 8)}` : "Preindexed"}</span></div>
          <div className="experiment-toolbar"><div className="mode-switch" aria-label="Execution mode"><button aria-pressed={input.mode === "preview"} className={input.mode === "preview" ? "selected" : ""} disabled={busy || testing} onClick={() => change({ mode: "preview" })}><Beaker size={15} /> Retrieval preview</button><button aria-pressed={input.mode === "live"} className={input.mode === "live" ? "selected" : ""} disabled={busy || testing} onClick={() => change({ mode: "live" })}><Sparkles size={15} /> Live comparison</button></div><button className="text-button toolbar-info" onClick={() => navigate("info")}>How it works <Info size={15} /></button></div>
          <div className={`mode-notice ${input.mode}`}><Info size={16} /><p>{input.mode === "preview" ? "Real document search, no API calls. Inspect the context ladder before measuring with your selected provider." : "Live tests send the question and retrieved passages to the selected provider. Every evidence check, answer attempt and answer-verification call counts towards the cost."}</p></div>
          <section className="panel query-panel"><div className="panel-heading"><div className="heading-with-icon"><BookOpen size={19} /><div><h2>Ask the document collection</h2><p>The system retrieves and expands the context automatically.</p></div></div><span className="subtle-tag">{example ? "Example question" : "Your question"}</span></div><fieldset disabled={busy || testing}><label className="field-label" htmlFor="query">What would you like to know?</label><textarea id="query" className="query-input" rows={3} value={input.query} maxLength={2000} placeholder="Ask a question about the indexed documents or simulation results…" onChange={event => change({ query: event.target.value })} /><details className="experiment-settings"><summary><Settings2 size={16} /><span>Experiment settings</span><small>N {input.initialN} → {input.maxN} · {count(input.maxContextTokens)} token cap · {Math.round(input.threshold * 100)}%</small><ChevronDown size={16} /></summary><div className="settings-grid"><label>Initial N<input aria-label="Initial N" type="number" min="1" max="64" value={input.initialN} onChange={event => change({ initialN: Number(event.target.value) })} /></label><label>Maximum N<input aria-label="Maximum N" type="number" min="2" max="128" value={input.maxN} onChange={event => change({ maxN: Number(event.target.value) })} /></label><label>Context token cap<input aria-label="Context token cap" type="number" min="2000" max="60000" step="1000" value={input.maxContextTokens} onChange={event => change({ maxContextTokens: Number(event.target.value) })} /></label><label>Decision threshold<select aria-label="Decision threshold" value={input.threshold} onChange={event => change({ threshold: Number(event.target.value) })}><option value="0.7">70%</option><option value="0.8">80%</option><option value="0.9">90%</option><option value="0.95">95%</option></select></label><label className="model-setting">Answer model · both paths<select aria-label="Answer model" value={input.generationModel} onChange={event => change({ generationModel: event.target.value as RunInput["generationModel"] })}>{providerConfig.models.map(model => <option value={model} key={model}>{model}</option>)}</select></label><label className="model-setting">Decision model<select aria-label="Decision model" value={input.decisionModel} onChange={event => change({ decisionModel: event.target.value as DecisionModel })}>{providerConfig.decisionModels.map(model => <option value={model} key={model}>{model}</option>)}</select></label></div><p>N counts ranked passages. {providerConfig.decisionService}. Both evidence scores must meet the threshold. Scores are not calibrated equally across providers. After generation, grounded, complete and useful must also pass. Rejection doubles N and repeats, up to the shared limits.</p></details></fieldset><div className="question-actions"><span>{input.mode === "preview" ? "No key needed · no model result is simulated" : apiKey ? "Session key ready · metered API calls" : "Add a key in AI connection"}</span>{busy ? <button className="button secondary" onClick={() => aborter.current?.abort()}><X size={16} /> Cancel run</button> : <button className="button primary" disabled={!manifest || input.query.trim().length < 3 || testing} onClick={() => run()}><Play size={16} />{input.mode === "preview" ? "Preview retrieval" : "Run comparison"}</button>}</div></section>
          {busy && <div className="running-banner" role="status"><LoaderCircle className="spin" size={17} /><span>Running {progress?.current}/{progress?.total}: {progress?.title}. Checking evidence and recording usage…</span></div>}
          <section className="case-section"><div className="section-heading"><h2>Questions grounded in the index</h2><span>{availableExamples.filter(item => item.answerable).length} available examples + {availableExamples.filter(item => !item.answerable).length} unsupported control</span></div><div className="scenario-grid">{availableExamples.map((item, index) => <button className={`scenario-card ${example?.id === item.id ? "selected" : ""}`} key={item.id} disabled={busy} onClick={() => change({ query: item.question })}><span className="scenario-index">{String(index + 1).padStart(2, "0")}</span><span><strong>{item.title}</strong><small>{item.category}</small></span>{example?.id === item.id ? <span className="scenario-check"><Check size={12} /></span> : <ChevronRight className="scenario-chevron" size={14} />}</button>)}</div><div className="suite-bar"><p>Run the full suite to compare answer context and total cost for every question.</p><button className="button secondary" disabled={busy || testing || input.mode !== "live" || !manifest} onClick={() => run(true)}><FlaskConical size={16} /> Run {availableExamples.length}-question suite</button></div>{example?.expectedEvidence.length ? <details className="expected-evidence"><summary><ChevronDown size={14} /> Expected evidence for this example</summary>{example.expectedEvidence.map(e => <p key={`${e.filename}-${e.page}`}>{e.filename}{e.filename.toLowerCase().endsWith(".pdf") ? ` · PDF page ${e.page}` : " · source text"}</p>)}<small>Reference for review only. Never sent to a model.</small></details> : null}</section>
          <GoldenSelector manifest={goldenManifest} selectedId={selectedGoldenId} onSelect={setSelectedGoldenId} onRun={runGolden} disabled={busy || testing} canRun={Boolean(manifest) && input.mode === "live"} error={goldenError} />
          <div ref={resultRef} className="result-anchor" aria-live="polite">{result && <p className="result-question"><strong>Question tested</strong>{result.input.query}</p>}{selectedGoldenResult && result?.mode === "live" && selectedGoldenResult.comparison.id === result.id && <GoldenCaseResult result={selectedGoldenResult} />}{result?.mode === "preview" ? <RetrievalPreview result={result} /> : result?.mode === "live" ? <LiveResults result={result} /> : <><div className="section-heading"><h2>The comparison</h2><span>Same answer model · different context strategy</span></div><EmptyResults /></>}</div>
          {result?.mode === "live" && <div className="feedback-bar"><div className="export-actions"><button className="text-button" onClick={() => downloadHtml([result], feedback)}><Download size={15} /> Download HTML</button><button className="text-button" onClick={() => downloadCsv([result], feedback)}><Download size={15} /> Download CSV</button></div><span>After checking the passages:</span><div>{["Both correct", "Large better", "Adaptive better", "Neither correct"].map(label => <button key={label} aria-pressed={feedback[result.id] === label} onClick={() => setFeedback(old => ({ ...old, [result.id]: label }))}>{label}</button>)}</div></div>}
        </>}
        {tab === "info" && <InfoPage />}
        {tab === "connection" && <div className="connection-page"><div className="section-eyebrow"><KeyRound size={15} /> YOUR AI PROVIDER</div><h1>Connect once.<br /><span>Measure real model calls.</span></h1><p className="page-intro">Choose a provider and use its answer and decision services. The key stays in memory until you reload or remove it.</p><div className="connection-grid"><section className="panel key-panel"><div className="panel-heading"><div><h2>{providerConfig.label} API key</h2><p>{apiKey ? "A key is set for this tab." : "No API key is configured."}</p></div><LockKeyhole size={20} /></div><label className="field-label" htmlFor="provider">AI provider</label><select id="provider" aria-label="AI provider" className="provider-select" value={input.provider} disabled={busy || testing} onChange={event => selectProvider(event.target.value as ProviderId)}>{providerIds.map(provider => <option key={provider} value={provider}>{providerConfigs[provider].label}</option>)}</select><p className="field-help">Switching provider removes the current key. Both RAG paths use the same answer model.</p><label className="field-label" htmlFor="api-key">{providerConfig.label} API key</label><div className="key-input-wrap"><input id="api-key" type={showKey ? "text" : "password"} value={keyDraft} onChange={event => setKeyDraft(event.target.value)} placeholder={input.provider === "google" ? "AIza…" : input.provider === "anthropic" ? "sk-ant-…" : "sk-…"} autoComplete="off" spellCheck={false} disabled={busy || testing} /><button className="icon-button" aria-label={showKey ? "Hide key" : "Show key"} onClick={() => setShowKey(old => !old)}>{showKey ? <EyeOff size={17} /> : <Eye size={17} />}</button></div><p className="field-help">Sent through this app server only to the selected AI provider. Never written to storage or exports.</p><div className="connection-actions"><button className="button primary" disabled={busy || testing || keyDraft.trim().length < 16} onClick={() => { setApiKey(keyDraft.trim()); setConnection({ kind: "saved", text: "Key set for this tab. No API call was made." }); }}><KeyRound size={16} /> Use key in this tab</button><button className="button secondary" disabled={busy || testing || (keyDraft.trim() || apiKey).length < 16} onClick={testConnection}>{testing ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} Test access</button></div><p className="field-help">Test access makes two small, billable calls with a fictional connection-test passage.</p>{connection && <div role="status" className={`connection-message ${connection.kind}`}>{connection.text}</div>}<div className="model-row"><span>Decision model</span><code>{input.decisionModel}</code></div><div className="model-row"><span>Answer model · both paths</span><select aria-label="Connection answer model" disabled={busy || testing} value={input.generationModel} onChange={event => change({ generationModel: event.target.value as RunInput["generationModel"] })}>{providerConfig.models.map(model => <option key={model} value={model}>{model}</option>)}</select></div><p className="field-help"><strong>{providerConfig.decisionService}</strong>. {providerConfig.decisionKind === "llm-judge" ? "Generated-score LLM judge, not a native decision endpoint. Its output tokens are billed. Use a workspace-scoped Anthropic API key." : "Native decision model; no decision output charge."}</p><p className="field-help">{providerConfig.cachePolicy}</p><div className="key-bottom"><span><LockKeyhole size={13} /> Memory only · cleared on reload</span><button className="text-button" disabled={busy || testing || !apiKey} onClick={forgetKey}><Trash2 size={14} /> Remove key</button></div></section><div className="connection-explainer"><h2>From documents to measured savings</h2><ol><li>Select a provider and add a key with access to its listed answer and decision models.</li><li>Choose Live comparison, then run one question or the complete example suite.</li><li>Compare the two answers, inspect their passages and review the total cost.</li></ol><p>OpenAI and Gemini use native decision APIs. Anthropic uses Claude Haiku as a structured-output LLM judge. This app does not connect to TypeSafe Jev.</p><p>The preview is available without a key. It uses the real local index and does not fabricate inference measurements.</p><a href={providerConfig.keyUrl} target="_blank" rel="noreferrer">Manage {providerConfig.label} API keys ↗</a><button className="button secondary" onClick={() => { change({ mode: "live" }); navigate("compare"); }}>Go to live comparison <ChevronRight size={15} /></button></div></div></div>}
        {tab === "history" && <div className="history-page"><div className="section-eyebrow"><History size={15} /> EXPERIMENT RESULTS</div><div className="history-heading"><div><h1>Evidence, context<br /><span>and the cost of deciding.</span></h1><p className="page-intro">Live comparisons from this tab. Review answers before treating cost reduction as useful savings.</p></div><div className="export-actions"><button className="button secondary" disabled={!history.length} onClick={() => downloadHtml(history, feedback)}><Download size={16} /> Download HTML</button><button className="button secondary" disabled={!history.length} onClick={() => downloadCsv(history, feedback)}><Download size={16} /> Download CSV</button><button className="button secondary" disabled={!history.length} onClick={() => download({ protocol: "adaptive-rag-v3", indexRevision: manifest?.revision, results: history.map(r => ({ ...r, humanReview: feedback[r.id] ?? "Not reviewed" })) })}><Download size={16} /> Export JSON</button></div></div>{lastGoldenRun && <GoldenSuiteResults run={lastGoldenRun} onDownload={() => downloadGolden(lastGoldenRun, feedback)} onDownloadCsv={() => downloadGoldenCsv(lastGoldenRun, feedback)} onView={value => viewRun(value.comparison)} disabled={busy || testing} />}{lastSuite && <div className="suite-report panel"><div><strong>Last question suite · {lastSuite.status}</strong><p>{lastSuite.results.length} of {lastSuite.expectedQuestions} comparisons received. The report preserves answers, all attempts, full chunk content and token ledgers.</p></div><div className="export-actions"><button className="button secondary" disabled={lastSuite.status === "running"} onClick={() => downloadHtml(lastSuite.results, feedback, lastSuite)}><Download size={16} /> Download suite HTML</button><button className="button secondary" disabled={lastSuite.status === "running"} onClick={() => downloadCsv(lastSuite.results, feedback, lastSuite)}><Download size={16} /> Download suite CSV</button></div></div>}<div className="summary-grid run-summary"><div><span>Comparable context reduction*</span><strong>{percent(largeContext ? (1 - smallContext / largeContext) * 100 : null)}</strong><small>{comparable.length} runs with published answers in both paths</small></div><div><span>Comparable path cost reduction</span><strong>{percent(comparableBaselineCost ? (1 - comparableAdaptiveCost / comparableBaselineCost) * 100 : null)}</strong><small>{comparable.length} published answer pairs · complete usage</small></div><div><span>Large / adaptive spend · complete runs</span><strong className="small-total">{money(baselineTotal)} / {money(adaptiveTotal)}</strong><small>{history.filter(r => r.baseline.outcome === "answer" && r.adaptive.outcome === "answer").length} / {history.length} runs with a cited answer in both paths</small></div></div><div className="panel table-scroll"><table className="history-table"><thead><tr><th>Question</th><th>N · large / adaptive</th><th>RAG context reduction*</th><th>Total cost · large / adaptive</th><th>Cost reduction</th><th>Review</th><th /></tr></thead><tbody>{history.map(r => <tr key={r.id}><td><strong>{examples.find(e => e.question === r.input.query)?.title ?? r.input.query}</strong><small>{providerConfigs[r.input.provider].label} · {r.input.generationModel} / {r.input.decisionModel} · {new Date(r.timestamp).toLocaleTimeString("en-GB")}</small></td><td>{r.baseline.generatorCalled ? r.baseline.passages.length : "—"} / {r.adaptive.generatorCalled ? r.adaptive.passages.length : "—"}<small>{r.adaptive.steps.length} gates / {r.adaptive.attempts.length} answer attempts · {r.adaptive.outcome.replaceAll("_", " ")}</small></td><td>{percent(r.contextSavedPercent)}</td><td>{r.baseline.usageComplete && r.adaptive.usageComplete ? `${money(r.baseline.totalCostUsd)} / ${money(r.adaptive.totalCostUsd)}` : "Incomplete"}</td><td>{percent(r.costSavedPercent)}</td><td>{feedback[r.id] ?? "Not reviewed"}</td><td><button className="text-button" disabled={busy || testing} onClick={() => viewRun(r)}>View</button></td></tr>)}</tbody></table>{!history.length && <div className="empty-history"><FlaskConical size={30} /><h2>No live results yet</h2><p>Connect an AI provider and run a question or the {availableExamples.length}-question suite. Retrieval previews are not recorded as model measurements.</p><button className="button secondary" onClick={() => navigate("compare")}>Open comparison</button></div>}</div><p className="measurement-note">*Context estimates sum RAG input across all generation attempts, including rejected answers. Costs include API-reported input and output usage, evidence gates and answer verification. Incomplete runs are excluded from totals. Different models, settings and outcomes are visible per run; this session aggregate is not a controlled benchmark. CSV uses one question per row, with both answers and tokens; its last column contains full chunks separated by semicolons and labeled by method and attempt.</p></div>}
      </main><footer className="app-footer"><span>ELFMo Decision Lab</span><span>Local index · explicit measurements</span><span>HACKATHON MVP</span></footer>
    </div>
  </div>;
}
