import type { RunInput, Sufficiency, Passage } from "./types";
export const PROTOCOL = "adaptive-rag-v2";
export function sufficient(result: Sufficiency, threshold: number) {
  for (const p of [result.sufficient, result.relevant]) if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("INVALID_DECISION");
  return result.sufficient >= threshold && result.relevant >= threshold;
}
export function validCitations(citations: string[], passages: Passage[], text: string) {
  const inline = [...text.matchAll(/\[([a-zA-Z0-9_-]+)\]/g)].map(m => m[1]);
  return citations.length > 0 && inline.length > 0 && [...citations, ...inline].every(id => passages.some(p => p.id === id));
}
