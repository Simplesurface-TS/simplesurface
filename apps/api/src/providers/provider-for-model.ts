/**
 * Per-conversation model → provider resolution (PR-5).
 *
 * The Moe chat orchestrator historically hardcoded its primary client
 * (Anthropic) and left `GenerateParams.model = ""` so each provider fell
 * back to its own default const. With per-conversation model selection
 * (`moe_runs.model_id`), a run can pin ANY user-visible model, so the
 * orchestrator must construct the RIGHT provider for the chosen model and
 * send the model's real `providerModelId`.
 *
 * This module is the single seam that maps a canonical MODEL_REGISTRY id
 * (e.g. "claude-sonnet-4-6") → a concrete `LlmProvider` instance + the
 * provider-API model string.
 *
 * Only providers with a real chat client are resolvable: Anthropic +
 * OpenAI. The registry also lists gemini/groq/fireworks/perplexity, but
 * those have NO chat client in this codebase — `providerForModel` returns
 * null for them, and the user-facing `/api/models` filter drops them so the
 * orchestrator never receives an unconstructable id. A null result means
 * "fall back to the platform default" (the orchestrator's default Anthropic
 * provider), which is also what a NULL `model_id` (no per-chat pin) yields.
 */

import { MODEL_REGISTRY, type ModelInfo, type ModelProvider } from "../lib/model-registry.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAIProvider } from "./openai.js";
import { FireworksTogetherProvider } from "./open-model.js";
import { providerKeyConfigured } from "./byok-resolver.js";
import { compatibilityForModel, type ProviderCompatibility } from "./compatibility.js";
import type { LlmProvider, ProviderName } from "./types.js";

/** Providers that have a real chat-completions client in this codebase. */
type ChatProviderName = Extract<ProviderName, ModelProvider>;
const CHAT_PROVIDERS: ReadonlySet<ChatProviderName> = new Set<ChatProviderName>([
  "anthropic",
  "openai",
  "fireworks",
]);

/**
 * True when `provider` has a real chat-completions client. A type guard so a
 * `ModelProvider` (the wide catalog union: gemini/groq/…) narrows to the
 * `ProviderName` the resolver + provider factory actually accept.
 */
export function isChatProvider(provider: ModelProvider): provider is ChatProviderName {
  return (CHAT_PROVIDERS as ReadonlySet<string>).has(provider);
}

/** Why a model must NOT be exposed to users, or null if it is safe to expose. */
export type ExposureBlockReason = "orphaned_model" | "no_chat_client" | "key_not_configured";

/**
 * Gate for enabling / making a model user-visible. A model is exposable only
 * when its provider has a real chat client AND that provider's platform key is
 * configured — otherwise a user would see a dropdown entry that silently fails
 * or wrong-falls-back to the default. Returns the blocking reason, or null when
 * the model is safe to expose. Pure (reads MODEL_REGISTRY + process.env), so it
 * is unit-testable without a Fastify boot.
 */
export function modelExposureBlockReason(modelId: string): ExposureBlockReason | null {
  const info = MODEL_REGISTRY[modelId];
  if (!info) return "orphaned_model";
  if (!isChatProvider(info.provider)) return "no_chat_client";
  if (!providerKeyConfigured(info.provider)) return "key_not_configured";
  return null;
}

/** Convenience inverse of {@link modelExposureBlockReason}. */
export function isModelExposable(modelId: string): boolean {
  return modelExposureBlockReason(modelId) === null;
}

export interface ResolvedModel {
  /** Canonical MODEL_REGISTRY id (the value persisted on moe_runs.model_id). */
  modelId: string;
  /** The catalog entry (provider, providerModelId, capabilities, pricing). */
  info: ModelInfo;
  /** A provider instance pinned to this model's `providerModelId`. */
  provider: LlmProvider;
  /** The exact model string to send on the provider API. */
  providerModelId: string;
  /** Provider wire-format capabilities used by adapter/tests, not UI branching. */
  compatibility: ProviderCompatibility;
}

/**
 * True when `modelId` is a known TEXT model whose provider has a chat
 * client — i.e. something the orchestrator can actually run as the chat
 * primary. Used by the `/api/models` filter so non-chat models never reach
 * the user selector.
 */
export function isUserSelectableChatModel(modelId: string): boolean {
  const info = MODEL_REGISTRY[modelId];
  return Boolean(info && (info.kind ?? "text") === "text" && isChatProvider(info.provider));
}

// Provider instances are cheap (the SDK client is built lazily per
// generate() call via clientFactory), but there's no reason to reconstruct
// one per request — memoize by modelId. The registry is static, so the
// cache never needs invalidation.
const providerCache = new Map<string, ResolvedModel>();

/**
 * Resolve a canonical model id to a provider instance + model string.
 * Returns null for unknown ids, image models, or providers without a chat
 * client — callers treat null as "use the platform default".
 */
export function providerForModel(modelId: string | null | undefined): ResolvedModel | null {
  if (!modelId) return null;
  const cached = providerCache.get(modelId);
  if (cached) return cached;

  const info = MODEL_REGISTRY[modelId];
  const compatibility = compatibilityForModel(modelId);
  if (
    !info ||
    !compatibility ||
    (info.kind ?? "text") !== "text" ||
    !isChatProvider(info.provider)
  ) {
    return null;
  }

  let provider: LlmProvider;
  switch (info.provider) {
    case "anthropic":
      provider = new AnthropicProvider({ model: info.providerModelId });
      break;
    case "openai":
      provider = new OpenAIProvider({ model: info.providerModelId });
      break;
    case "fireworks":
      provider = new FireworksTogetherProvider({ model: "deepseek-v4-pro" });
      break;
    default:
      // Unreachable given the CHAT_PROVIDERS guard above, but keeps the
      // switch exhaustive if a chat provider is added to the set without a
      // case here.
      return null;
  }

  const resolved: ResolvedModel = {
    modelId,
    info,
    provider,
    providerModelId: info.providerModelId,
    compatibility,
  };
  providerCache.set(modelId, resolved);
  return resolved;
}
