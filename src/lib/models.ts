export const providerIds = ["openai", "anthropic", "google"] as const;
export type ProviderId = typeof providerIds[number];
export const modelIds = ["gpt-6-sol", "gpt-6-luna", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-3.8-flash"] as const;
export type GenerationModel = typeof modelIds[number];
export const decisionModelIds = ["gpt-6-luna", "claude-haiku-5-5", "gemini-decision-1"] as const;
export type DecisionModel = typeof decisionModelIds[number];
export type ModelId = GenerationModel | DecisionModel;
type ProviderConfig = {
  label: string; models: readonly GenerationModel[]; decisionModels: readonly DecisionModel[];
  defaultGenerationModel: GenerationModel; defaultDecisionModel: DecisionModel;
  decisionService: string; decisionKind: "native" | "llm-judge";
  cachePolicy: string; pricingSource: string; decisionSource: string; keyUrl: string;
};
export const providerConfigs: Record<ProviderId, ProviderConfig> = {
  openai: {
    label: "OpenAI", models: ["gpt-6-sol", "gpt-6-luna"], decisionModels: ["gpt-6-luna"],
    defaultGenerationModel: "gpt-6-sol", defaultDecisionModel: "gpt-6-luna",
    decisionService: "OpenAI Decisions", decisionKind: "native",
    cachePolicy: "Explicit prompt-cache mode without breakpoints disables prompt caching for both services.",
    pricingSource: "https://developers.openai.com/api/docs/pricing",
    decisionSource: "https://developers.openai.com/api/docs/guides/decisions",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  anthropic: {
    label: "Anthropic", models: ["claude-sonnet-5-5", "claude-haiku-5-5"], decisionModels: ["claude-haiku-5-5"],
    defaultGenerationModel: "claude-sonnet-5-5", defaultDecisionModel: "claude-haiku-5-5",
    decisionService: "Claude Haiku structured-output judge", decisionKind: "llm-judge",
    cachePolicy: "No cache_control is sent. Anthropic prompt caching is opt-in. Judge output tokens are billed.",
    pricingSource: "https://platform.claude.com/docs/en/models/overview",
    decisionSource: "https://platform.claude.com/cookbook/capabilities-classification-guide",
    keyUrl: "https://platform.claude.com/settings/keys",
  },
  google: {
    label: "Google Gemini", models: ["gemini-3.8-flash"], decisionModels: ["gemini-decision-1"],
    defaultGenerationModel: "gemini-3.8-flash", defaultDecisionModel: "gemini-decision-1",
    decisionService: "Gemini Decisions", decisionKind: "native",
    cachePolicy: "Gemini generation may use automatic implicit caching; reported cached tokens are priced. Decisions has no context caching. Cache effects can influence comparisons.",
    pricingSource: "https://ai.google.dev/gemini-api/docs/pricing",
    decisionSource: "https://aistudio.google.com/docs/decisions-api",
    keyUrl: "https://aistudio.google.com/api-keys",
  },
};
