import type { GenerationModel, Usage } from "./types";
export const PRICING_DATE = "2026-12-01";
export const PRICING_SOURCE = "https://developers.openai.com/api/docs/pricing";
export const DECISIONS_SOURCE = "https://developers.openai.com/api/docs/guides/decisions#pricing-and-availability";
export const rates = {
  "gpt-6-sol": { input: 2, output: 10, cached: 0.2, cacheWrite: 2.5 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cached: 0.01, cacheWrite: 0.125 },
};
// Global Standard short-context list rates. Both providers use explicit mode with no
// breakpoints, disabling prompt caching. Counts remain visible if the API reports it.
export function cost(usage: Usage, model: GenerationModel, decisions = false): number {
  const r = rates[model];
  const ordinary = Math.max(0, usage.input - usage.cached - usage.cacheWrite);
  return (ordinary * r.input + usage.cached * r.cached + usage.cacheWrite * r.cacheWrite + (decisions ? 0 : usage.output * r.output)) / 1e6;
}
export function inputCost(tokens: number, model: GenerationModel, decisions = false) { return cost({ input: tokens, output: 0, cached: 0, cacheWrite: 0, calls: 0 }, model, decisions); }
