import type { Usage } from "./types";
import type { ModelId } from "./models";
export const PRICING_DATE = "2026-12-02";
export const GEMINI_RATE_VALID_UNTIL = "2026-12-31";
export const PRICING_SOURCE = "https://developers.openai.com/api/docs/pricing";
export const DECISIONS_SOURCE = "https://developers.openai.com/api/docs/guides/decisions#pricing-and-availability";
export const rates = {
  "gpt-6-sol": { input: 2, output: 10, cached: 0.2, cacheWrite: 2.5 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cached: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cached: 0.01, cacheWrite: 0.125 },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cached: 0.075, cacheWrite: 0.75 },
  "gemini-decision-1": { input: 0.1, output: 0, cached: 0.1, cacheWrite: 0.1 },
};
// Published Standard text list rates; providers normalize all cache subsets into input.
export function cost(usage: Usage, model: ModelId, decisions = false, at = new Date()): number {
  let r = rates[model];
  if (model === "claude-haiku-5-5" && usage.input > 100000) r = { input: 0.5, output: 2.5, cached: 0.05, cacheWrite: 0.625 };
  if (model === "gemini-3.8-flash" && at.toISOString().slice(0, 10) > GEMINI_RATE_VALID_UNTIL) r = { input: 1.5, output: 7.5, cached: 0.15, cacheWrite: 1.5 };
  const ordinary = Math.max(0, usage.input - usage.cached - usage.cacheWrite);
  return (ordinary * r.input + usage.cached * r.cached + usage.cacheWrite * r.cacheWrite + (decisions && model === "gpt-6-luna" ? 0 : usage.output * r.output)) / 1e6;
}
export function inputCost(tokens: number, model: ModelId, decisions = false) { return cost({ input: tokens, output: 0, cached: 0, cacheWrite: 0, calls: 0 }, model, decisions); }
