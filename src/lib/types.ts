import { z } from "zod";

export const modelIds = ["gpt-6-sol", "gpt-6-luna"] as const;
export type GenerationModel = typeof modelIds[number];
export const inputSchema = z.object({
  mode: z.enum(["preview", "live"]), query: z.string().trim().min(3).max(2000),
  initialN: z.number().int().min(1).max(64), maxN: z.number().int().min(2).max(128),
  maxContextTokens: z.number().int().min(2000).max(60000),
  threshold: z.number().min(0.5).max(0.99), generationModel: z.enum(modelIds),
}).refine(value => value.initialN <= value.maxN, "Initial N must not exceed maximum N");
export type RunInput = z.infer<typeof inputSchema>;
export const defaultInput: RunInput = { mode: "preview", query: "", initialN: 2, maxN: 64, maxContextTokens: 32000, threshold: 0.8, generationModel: "gpt-6-sol" };
export type CorpusDocument = { id: string; filename: string; title: string; collection: string; pages: number; sha256: string };
export type CorpusManifest = { version: number; revision: string; builtAt: string; method: string; documentCount: number; pageCount: number; passageCount: number; collections: Record<string, number>; documents: CorpusDocument[] };
export type Passage = { id: string; documentId: string; filename: string; title: string; page: number; part: number; text: string; collection: string; score: number; tokens: number };
export type Usage = { input: number; output: number; cached: number; cacheWrite: number; calls: number };
export const zeroUsage = (): Usage => ({ input: 0, output: 0, cached: 0, cacheWrite: 0, calls: 0 });
export function addUsage(...items: Usage[]): Usage { return items.reduce((a, b) => ({ input: a.input + b.input, output: a.output + b.output, cached: a.cached + b.cached, cacheWrite: a.cacheWrite + b.cacheWrite, calls: a.calls + b.calls }), zeroUsage()); }
export const answerSchema = z.object({ answer: z.string(), answered: z.boolean(), citations: z.array(z.string()) });
export type Answer = z.infer<typeof answerSchema>;
export type Generation = { answer: Answer; usage: Usage; model: string };
export type Sufficiency = { sufficient: number; relevant: number; usage: Usage; model: string };
export type Retrieval = { passages: Passage[]; totalMatches: number; contextTokens: number; budgetLimited: boolean; revision: string; searchMs: number };
export type Step = { n: number; contextTokens: number; sufficient: number; relevant: number; usage: Usage; costUsd: number; elapsedMs: number; model: string };
export type StopReason = "sufficient" | "max_n" | "exhausted" | "context_limit" | "empty" | "provider_error";
export type Branch = { outcome: "answer" | "no_evidence" | "unverified" | "error"; answer: string; passages: Passage[]; contextTokens: number; generatorCalled: boolean; generationUsage: Usage; decisionUsage: Usage; generationCostUsd: number; decisionCostUsd: number; totalCostUsd: number; elapsedMs: number; citationsValid: boolean; steps: Step[]; stopReason: StopReason; usageComplete: boolean; error?: string; actualModel?: string };
export type Preview = { mode: "preview"; input: RunInput; retrieval: Retrieval; ladder: { n: number; contextTokens: number; generatorInputOnlyUsd: number; cumulativeDecisionInputOnlyUsd: number }[]; pricingDate: string; protocol: string };
export type Comparison = { mode: "live"; id: string; timestamp: string; input: RunInput; baseline: Branch; adaptive: Branch; retrieval: Omit<Retrieval, "passages">; contextSavedPercent: number | null; costSavedPercent: number | null; totalCostUsd: number; pricingDate: string; protocol: string; provider: string; elapsedMs: number };
export type Example = { id: string; title: string; category: string; question: string; expectedEvidence: { filename: string; page: number; terms: string[] }[]; answerable: boolean };
