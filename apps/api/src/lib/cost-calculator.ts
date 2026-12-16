/**
 * Moe Studio v1 cost calculator.
 *
 * Model-aware USD cost from a token-usage record. Replaces the
 * Sonnet-only cost math in apps/api/src/skills/_runtime/cache-token-fields.ts
 * with a registry-driven implementation that handles all six v1.1
 * providers (Anthropic, OpenAI, Gemini, Groq, Fireworks, Perplexity).
 *
 * Spec: docs/MOE_STUDIO_SPEC.md §4
 * Build plan: docs/MOE_STUDIO_BUILD_PLAN.md §3 B2
 */

import { getModel, PERPLEXITY_PER_REQUEST_USD } from "./model-registry.js";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number; // Anthropic-only
}

/**
 * Compute USD cost for a single model call. Handles all 6 providers.
 *
 * For Perplexity models, the per-request flat fee is ADDED on top of the
 * per-token cost (we charge once per call, not per token).
 */
export function computeCostUsd(modelId: string, usage: TokenUsage): number {
  const model = getModel(modelId);
  if (!model) {
    throw new Error(`Unknown model: ${modelId}`);
  }

  // Image-generation models are per-image-priced, not per-token. The
  // run executor calls computeCostUsd with a zeroed token usage just
  // to roll the step cost into the run aggregate; the actual cost
  // comes off `pricePerImageUsd`. One image per call in v1.
  if (model.kind === "image") {
    return model.pricePerImageUsd ?? 0;
  }

  // Cached input is priced separately if the model supports it
  const cachedTok = usage.cachedInputTokens ?? 0;
  const uncachedInputTok = Math.max(0, usage.inputTokens - cachedTok);

  const inputCost =
    (uncachedInputTok / 1_000_000) * model.pricePer1MInputUsd +
    (cachedTok / 1_000_000) * (model.pricePer1MCachedInputUsd ?? model.pricePer1MInputUsd);

  const cacheWriteCost =
    model.pricePer1MCacheWriteUsd !== null
      ? ((usage.cacheCreationInputTokens ?? 0) / 1_000_000) * model.pricePer1MCacheWriteUsd
      : 0;

  const outputCost = (usage.outputTokens / 1_000_000) * model.pricePer1MOutputUsd;

  const perRequestFee = PERPLEXITY_PER_REQUEST_USD[modelId] ?? 0;

  return inputCost + cacheWriteCost + outputCost + perRequestFee;
}
