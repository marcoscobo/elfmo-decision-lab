import type { RunInput } from "../types";
import { providerConfigs } from "../models";
import { createLiveProvider, ProviderError, type Provider } from "../provider";
import { createAnthropicProvider } from "./anthropic";
import { createGeminiProvider } from "./gemini";

export function createProvider(key: string, input: RunInput, signal: AbortSignal, transport: typeof fetch = fetch): Provider {
  const config = providerConfigs[input.provider];
  if (!config || !config.models.includes(input.generationModel) || !config.decisionModels.includes(input.decisionModel)) throw new ProviderError("INVALID_PROVIDER_SELECTION", 400);
  if (input.provider === "anthropic") return createAnthropicProvider(key, input, signal, transport);
  if (input.provider === "google") return createGeminiProvider(key, input, signal, transport);
  return createLiveProvider(key, signal, transport);
}
