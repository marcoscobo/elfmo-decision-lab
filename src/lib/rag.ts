import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { openCorpus } from "./corpus";
import { getEncoding } from "js-tiktoken";
import type { CorpusManifest, Passage, Retrieval } from "./types";

type Index = { manifest: CorpusManifest; passages: Omit<Passage, "score" | "tokens">[]; lengths: number[]; averageLength: number; postings: Record<string, number[]> };
let loaded: Promise<Index> | undefined;
let encoding: ReturnType<typeof getEncoding> | undefined;
const tokenCache = new Map<string, number>();
export function tokens(text: string) { encoding ??= getEncoding("o200k_base"); return encoding.encode(text, [], []).length; }
export function loadIndex() {
  const key = process.env.RAG_INDEX_KEY;
  if (process.env.VERCEL && !key) return Promise.reject(Error("CORPUS_KEY_REQUIRED"));
  const filename = key ? "rag-index.enc" : "rag-index.json.gz";
  loaded ??= readFile(path.join(process.cwd(), "data", filename)).then(raw => JSON.parse(gunzipSync(openCorpus(raw, key, Boolean(process.env.VERCEL))).toString("utf8")) as Index).catch(error => { loaded = undefined; throw error; });
  return loaded;
}
export async function corpusManifest() { return (await loadIndex()).manifest; }
const stop = new Set("a an the and or of to in on for from with by as at is are was were be been being it its this that these those what which how when where why can could should would do does did have has had not no yes about according using use into than then their there they you your we our if only also que de del la el los las un una en y o para por con como cual se es son le al".split(" "));
export function queryTerms(text: string) { return [...new Set((text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replaceAll("_", " ").match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []).filter(term => term.length > 1 && !stop.has(term)))]; }
export function formatPassage(p: Pick<Passage, "id" | "filename" | "page" | "text">) { return `[${p.id}] ${p.filename} | PDF page ${p.page}\n${p.text}`; }
export function contextText(passages: Passage[]) { return passages.map(formatPassage).join("\n\n---\n\n"); }
export function contextTokenCount(passages: Passage[]) { return passages.length ? tokens(contextText(passages)) : 0; }
export function ladder(initial: number, maximum: number) {
  if (maximum < 1) return [];
  const result = [Math.min(initial, maximum)];
  while (result[result.length - 1] < maximum) result.push(Math.min(result[result.length - 1] * 2, maximum));
  return result;
}
export async function retrieve(query: string, maximum: number, budget: number): Promise<Retrieval> {
  const start = performance.now(); const index = await loadIndex();
  const terms = queryTerms(query); const scores = new Map<number, number>(); const matched = new Map<number, number>();
  for (const term of terms) {
    const posting = index.postings[term]; if (!posting) continue;
    const idf = Math.log(1 + (index.passages.length - posting.length / 2 + 0.5) / (posting.length / 2 + 0.5));
    for (let j = 0; j < posting.length; j += 2) {
      const id = posting[j], tf = posting[j + 1];
      const score = idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * index.lengths[id] / index.averageLength));
      scores.set(id, (scores.get(id) ?? 0) + score); matched.set(id, (matched.get(id) ?? 0) + 1);
    }
  }
  const ranked = [...scores.entries()].map(([id, score]) => ({ id, score: score * (0.6 + 0.4 * (matched.get(id) ?? 0) / Math.max(1, terms.length)) })).sort((a, b) => b.score - a.score || a.id - b.id);
  const output: Passage[] = []; let runningTokens = 0; let budgetLimited = false;
  for (const candidate of ranked.slice(0, maximum)) {
    const raw = index.passages[candidate.id]; let count = tokenCache.get(raw.id);
    if (count === undefined) { count = tokens(formatPassage(raw)); tokenCache.set(raw.id, count); }
    if (runningTokens + count + 5 > budget) { budgetLimited = true; break; }
    output.push({ ...raw, score: candidate.score, tokens: count }); runningTokens += count + 5;
  }
  // Check the serialized context too; whole-text encoding can differ at boundaries.
  while (contextTokenCount(output) > budget) { output.pop(); budgetLimited = true; }
  return { passages: output, totalMatches: ranked.length, contextTokens: contextTokenCount(output), budgetLimited, revision: index.manifest.revision, searchMs: Math.round(performance.now() - start) };
}
