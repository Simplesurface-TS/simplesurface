import { MODEL_REGISTRY, type ModelProvider } from "../lib/model-registry.js";

/**
 * Provider wire-format capabilities that matter to Moe's canonical
 * message contract. Product surfaces should depend on ProviderMessage /
 * GenerateResponse; provider-specific quirks belong at the adapter boundary.
 */
export interface ProviderCompatibility {
  provider: ModelProvider;
  /** Provider rejects empty/whitespace-only text blocks on input. */
  rejectsEmptyTextBlocks: boolean;
  /** Provider supports Anthropic-style explicit prompt cache breakpoints. */
  supportsPromptCacheControl: boolean;
  /** Provider can force a specific tool/function call. */
  supportsForcedToolChoice: boolean;
  /** Provider can disable parallel tool use while leaving choice automatic. */
  supportsAutoSingleToolChoice: boolean;
  /** Adapter is responsible for returning only canonical blocks Moe understands. */
  outputCanonicalizedByAdapter: true;
  notes?: string;
}

const DEFAULT_UNWIRED_COMPATIBILITY: Omit<ProviderCompatibility, "provider"> = {
  rejectsEmptyTextBlocks: true,
  supportsPromptCacheControl: false,
  supportsForcedToolChoice: false,
  supportsAutoSingleToolChoice: false,
  outputCanonicalizedByAdapter: true,
  notes: "Cataloged provider without a Moe chat adapter yet.",
};

const PROVIDER_COMPATIBILITY: Record<ModelProvider, ProviderCompatibility> = {
  anthropic: {
    provider: "anthropic",
    rejectsEmptyTextBlocks: true,
    supportsPromptCacheControl: true,
    supportsForcedToolChoice: true,
    supportsAutoSingleToolChoice: true,
    outputCanonicalizedByAdapter: true,
    notes:
      "Anthropic Messages API. Adapter strips empty text blocks and prompt-cache hints are explicit.",
  },
  openai: {
    provider: "openai",
    rejectsEmptyTextBlocks: true,
    supportsPromptCacheControl: false,
    supportsForcedToolChoice: true,
    supportsAutoSingleToolChoice: true,
    outputCanonicalizedByAdapter: true,
    notes:
      "OpenAI Chat Completions. Adapter maps tool_calls to Moe tool_use blocks; cache is provider-managed.",
  },
  gemini: {
    ...DEFAULT_UNWIRED_COMPATIBILITY,
    provider: "gemini",
    notes:
      "Future Vertex AI adapter should map GenerateContent parts/function calls into Moe's canonical blocks.",
  },
  groq: { ...DEFAULT_UNWIRED_COMPATIBILITY, provider: "groq" },
  fireworks: {
    provider: "fireworks",
    rejectsEmptyTextBlocks: true,
    supportsPromptCacheControl: false,
    supportsForcedToolChoice: true,
    supportsAutoSingleToolChoice: true,
    outputCanonicalizedByAdapter: true,
    notes:
      "OpenAI-compatible Fireworks chat with Together host failover; provider-native reasoning is replayed across tool turns.",
  },
  perplexity: {
    ...DEFAULT_UNWIRED_COMPATIBILITY,
    provider: "perplexity",
    notes: "Future adapter must decide how native web citations map into Moe sources/citations.",
  },
};

export function compatibilityForProvider(provider: ModelProvider): ProviderCompatibility {
  return PROVIDER_COMPATIBILITY[provider];
}

export function compatibilityForModel(modelId: string): ProviderCompatibility | null {
  const info = MODEL_REGISTRY[modelId];
  if (!info) return null;
  return compatibilityForProvider(info.provider);
}
