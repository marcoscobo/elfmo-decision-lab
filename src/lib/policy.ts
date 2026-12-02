import type { Sufficiency, Verification, Passage } from "./types";
export const PROTOCOL = "adaptive-rag-v3-answer-verification";
function probabilities(values: number[]) {
  for (const p of values) if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("INVALID_DECISION");
}
export function sufficient(result: Sufficiency, threshold: number) {
  probabilities([result.sufficient, result.relevant]);
  return result.sufficient >= threshold && result.relevant >= threshold;
}
export function verified(result: Verification, threshold: number) {
  probabilities([result.grounded, result.complete, result.useful]);
  return result.grounded >= threshold && result.complete >= threshold && result.useful >= threshold;
}
export function validCitations(citations: string[], passages: Passage[], text: string) {
  const inline = [...text.matchAll(/\[([^\[\]\n]+)\]/g)].map(m => m[1]);
  const allowed = new Set(passages.map(p => p.id));
  return citations.length > 0 && inline.length > 0
    && [...citations, ...inline].every(id => allowed.has(id))
    && inline.every(id => citations.includes(id)) && citations.every(id => inline.includes(id));
}
