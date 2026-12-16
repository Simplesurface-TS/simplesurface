import { MODELS } from "../moe-next/models.js";

/**
 * Moe Studio v1 model registry.
 *
 * Canonical catalog of inference + web-grounded models available
 * in the Studio model picker. Source of truth for pricing,
 * provider routing, and capability flags.
 *
 * Spec: docs/MOE_STUDIO_SPEC.md §4 (ModelInfo) + §7 (v1.1 palette)
 * Build plan: docs/MOE_STUDIO_BUILD_PLAN.md §3 B2
 */

export type ModelProvider = "anthropic" | "openai" | "gemini" | "groq" | "fireworks" | "perplexity";
/**
 * Modality of the model. Text models go through the chat-completions
 * path (`runInference`); image models go through `generateImage`. The
 * run executor branches on this — never on provider — so a future
 * provider that adds image models (Replicate, OpenAI's gpt-image-1)
 * slots in without touching the dispatch logic.
 *
 * Default `"text"` so existing entries don't need explicit annotation.
 */
export type ModelKind = "text" | "image";

export interface ModelInfo {
  id: string; // canonical id used by Moe Studio
  provider: ModelProvider;
  providerModelId: string; // exact id to send to the provider API
  displayName: string; // shown in the model picker
  /** Modality discriminator. Defaults to "text" when omitted. */
  kind?: ModelKind;
  contextWindow: number; // in tokens (image models: 0 / unused)
  pricePer1MInputUsd: number;
  pricePer1MOutputUsd: number;
  pricePer1MCachedInputUsd: number | null; // null = no cache pricing
  pricePer1MCacheWriteUsd: number | null; // null = no cache write pricing (Anthropic only)
  /**
   * Per-image USD price for image-generation models. Used by the cost
   * calculator instead of per-token pricing when `kind === "image"`.
   * Undefined for text models.
   */
  pricePerImageUsd?: number;
  /**
   * Default image dimensions for image-generation models. The Studio
   * step editor seeds the width/height inputs with this; the run
   * executor falls back to it when the step doesn't carry explicit
   * dimensions. Undefined for text models.
   */
  defaultDimensions?: { width: number; height: number };
  supportsToolCalling: boolean;
  supportsVision: boolean;
  webGrounded: boolean; // Perplexity Sonar = true; everything else = false
  notes?: string; // human-readable annotation, surfaced in dev tools
}

export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  // === Anthropic ===
  "claude-sonnet-5": {
    id: "claude-sonnet-5",
    provider: "anthropic",
    providerModelId: "claude-sonnet-5",
    displayName: "Claude Sonnet 5",
    contextWindow: 1_000_000,
    // Standard pricing, taken directly from Anthropic's published pricing
    // table (not derived from Sonnet 4.5 ratios): base $2 / $10 per 1M
    // input/output, 5-minute cache write $2.50, cache hits $0.20.
    // The $2/$10 rate launched as "introductory pricing through 2026-08-31";
    // the scheduled 2026-09-01 increase to $3/$15 was CANCELLED and $2/$10 is
    // now the standard price — see the note at
    // https://platform.claude.com/docs/en/about-claude/pricing
    // ("The previously scheduled increase to $3/$15 per million input/output
    // tokens on September 1, 2026 will not occur"). Do not "correct" these
    // back up: these constants drive every cost and credit figure we report,
    // and $3/$15 would over-report Sonnet 5 spend by ~50%. This correction is
    // going-forward only — the prior $3/$15 window is NOT retro-applied to
    // existing ledger / metered_usage_events rows.
    pricePer1MInputUsd: 2.0,
    pricePer1MOutputUsd: 10.0,
    pricePer1MCachedInputUsd: 0.2,
    pricePer1MCacheWriteUsd: 2.5,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
    notes:
      "Anthropic Sonnet 5 at standard pricing ($2/$10 per 1M input/output tokens). The $2/$10 rate launched as introductory pricing through 2026-08-31; the scheduled 2026-09-01 increase to $3/$15 was cancelled and $2/$10 is now the standard price. No non-default sampling params or manual extended thinking.",
  },
  "claude-sonnet-4-6": {
    id: "claude-sonnet-4-6",
    provider: "anthropic",
    // Real Anthropic API model string. The canonical key/id stays
    // `claude-sonnet-4-6` (system-wide branding — DB seeds, official
    // experts, evals all reference it; do NOT rename), but the dated
    // providerModelId MUST be a model Anthropic actually serves.
    // `claude-sonnet-4-6-20250929` does NOT exist — Anthropic returns
    // 404 not_found_error for it, which silently broke EVERY custom
    // Expert's Claude step (the registry default). The model released
    // 2025-09-29 is Sonnet 4.5; `claude-sonnet-4-5-20250929` is the
    // dated id the rest of the app (providers/anthropic.ts, failover
    // client) already sends successfully. A deliberate bump to a real
    // 4.6 id is a separate model-change sprint (eval re-baseline).
    providerModelId: "claude-sonnet-4-5-20250929",
    displayName: "Claude Sonnet 4.6",
    contextWindow: 200_000,
    pricePer1MInputUsd: 3,
    pricePer1MOutputUsd: 15,
    pricePer1MCachedInputUsd: 0.3,
    pricePer1MCacheWriteUsd: 3.75,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
  },
  "claude-haiku-4-5": {
    id: "claude-haiku-4-5",
    provider: "anthropic",
    providerModelId: "claude-haiku-4-5-20251001",
    displayName: "Claude Haiku 4.5",
    contextWindow: 200_000,
    // Anthropic's published Haiku 4.5 pricing: $1 / $5 per 1M input/output,
    // 5-minute cache write $1.25, cache hits $0.10
    // (https://platform.claude.com/docs/en/about-claude/pricing). The prior
    // $0.80 / $4.00 / $0.08 / $1.00 values were Haiku 3.5's rates, carried
    // over when this entry was added and never corrected — same class as the
    // Sonnet 5 pricing fix (#797). These constants drive every cost and
    // credit figure we report; $0.80/$4 under-reports Haiku 4.5 spend by 20%.
    // Going-forward only — not retro-applied to existing ledger /
    // metered_usage_events rows.
    pricePer1MInputUsd: 1,
    pricePer1MOutputUsd: 5,
    pricePer1MCachedInputUsd: 0.1,
    pricePer1MCacheWriteUsd: 1.25,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
  },

  // === OpenAI ===
  "gpt-4o": {
    id: "gpt-4o",
    provider: "openai",
    providerModelId: "gpt-4o-2024-11-20",
    displayName: "GPT-4o",
    contextWindow: 128_000,
    pricePer1MInputUsd: 2.5,
    pricePer1MOutputUsd: 10,
    pricePer1MCachedInputUsd: 1.25,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
  },

  // === Gemini (Vertex AI) ===
  "gemini-2.5-flash": {
    id: "gemini-2.5-flash",
    provider: "gemini",
    providerModelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    contextWindow: 1_000_000,
    pricePer1MInputUsd: 0.3,
    pricePer1MOutputUsd: 2.5,
    pricePer1MCachedInputUsd: 0.03, // ~90% off per Vertex docs
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
    notes: "Integrate via Vertex AI (service-account auth), NOT AI Studio. 1M context.",
  },
  "gemini-2.5-pro": {
    id: "gemini-2.5-pro",
    provider: "gemini",
    providerModelId: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    contextWindow: 1_000_000,
    pricePer1MInputUsd: 1.25,
    pricePer1MOutputUsd: 10,
    pricePer1MCachedInputUsd: 0.125,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: true,
    webGrounded: false,
    notes: "Long-doc analyst reasoning. <=200k input = base price; >200k = 2x.",
  },

  // === Groq ===
  "llama-3.1-8b-instant": {
    id: "llama-3.1-8b-instant",
    provider: "groq",
    providerModelId: "llama-3.1-8b-instant",
    displayName: "Llama 3.1 8B Instant",
    contextWindow: 128_000,
    pricePer1MInputUsd: 0.05,
    pricePer1MOutputUsd: 0.08,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: false,
    webGrounded: false,
    notes: "Fast-cheap default; 840 TPS.",
  },
  "llama-3.3-70b-versatile": {
    id: "llama-3.3-70b-versatile",
    provider: "groq",
    providerModelId: "llama-3.3-70b-versatile",
    displayName: "Llama 3.3 70B Versatile",
    contextWindow: 128_000,
    pricePer1MInputUsd: 0.59,
    pricePer1MOutputUsd: 0.79,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true, // NOTE: Llama 3.3 70B supports tools on Groq (NOT on Fireworks)
    supportsVision: false,
    webGrounded: false,
    notes: "Balanced OSS at 276 TPS. Tool-calling supported on Groq path (not on Fireworks).",
  },

  // === Fireworks ===
  "fireworks-deepseek-v4-pro": {
    id: "fireworks-deepseek-v4-pro",
    provider: "fireworks",
    providerModelId: MODELS["deepseek-v4-pro"].hosts.fireworks.id,
    displayName: MODELS["deepseek-v4-pro"].label,
    contextWindow: 131_072,
    pricePer1MInputUsd: MODELS["deepseek-v4-pro"].hosts.fireworks.price.in,
    pricePer1MOutputUsd: MODELS["deepseek-v4-pro"].hosts.fireworks.price.out,
    pricePer1MCachedInputUsd: MODELS["deepseek-v4-pro"].hosts.fireworks.price.cached,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: false,
    webGrounded: false,
    notes: "Fireworks primary with Together fallback. IDs and prices come from moe-next/models.ts.",
  },
  "fireworks-kimi-k2-6": {
    id: "fireworks-kimi-k2-6",
    provider: "fireworks",
    providerModelId: "accounts/fireworks/models/kimi-k2-instruct-0905",
    displayName: "Kimi K2.6",
    contextWindow: 256_000,
    pricePer1MInputUsd: 0.95,
    pricePer1MOutputUsd: 4,
    pricePer1MCachedInputUsd: 0.16,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: false,
    webGrounded: false,
    notes: "Long-context workhorse. Tool-calling verified in Fireworks docs example.",
  },

  // === Fireworks — image generation ===
  // Per-image-priced text-to-image models. The run executor dispatches
  // these to `FireworksProvider.generateImage` instead of `runInference`
  // based on `kind: "image"`. Token-pricing fields are zeroed because
  // the cost calculator branches to `pricePerImageUsd` before touching
  // them — keeping them on the schema avoids a wider type split.
  //
  // Pricing reference (2026-05-14): Fireworks lists FLUX.1 Schnell and
  // SSD-1B at ~$0.0005 per 1024×1024 image. Verify against
  // https://fireworks.ai/pricing when adding new image models.
  "fireworks-flux-1-schnell": {
    id: "fireworks-flux-1-schnell",
    provider: "fireworks",
    providerModelId: "accounts/fireworks/models/flux-1-schnell-fp8",
    displayName: "FLUX.1 Schnell",
    kind: "image",
    contextWindow: 0,
    pricePer1MInputUsd: 0,
    pricePer1MOutputUsd: 0,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    pricePerImageUsd: 0.0005,
    defaultDimensions: { width: 1024, height: 1024 },
    supportsToolCalling: false,
    supportsVision: false,
    webGrounded: false,
    notes:
      "Open-source text-to-image. Fast (~1.5s/image), cheap, good quality. Routed to FireworksProvider.generateImage; per-image pricing.",
  },
  "fireworks-ssd-1b": {
    id: "fireworks-ssd-1b",
    provider: "fireworks",
    providerModelId: "accounts/fireworks/models/SSD-1B",
    displayName: "SSD-1B (SDXL distilled)",
    kind: "image",
    contextWindow: 0,
    pricePer1MInputUsd: 0,
    pricePer1MOutputUsd: 0,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    pricePerImageUsd: 0.0005,
    defaultDimensions: { width: 1024, height: 1024 },
    supportsToolCalling: false,
    supportsVision: false,
    webGrounded: false,
    notes:
      "Stable Diffusion XL distilled for speed. Per-image pricing; routed to FireworksProvider.generateImage.",
  },

  // === Perplexity Sonar ===
  "perplexity-sonar": {
    id: "perplexity-sonar",
    provider: "perplexity",
    providerModelId: "sonar",
    displayName: "Perplexity Sonar",
    contextWindow: 127_000,
    pricePer1MInputUsd: 1, // $1/M tokens + $5/1k requests; the per-request cost is added at run-time
    pricePer1MOutputUsd: 1,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: false,
    webGrounded: true,
    notes:
      "Web-grounded inference. Includes citations array. Per-request flat fee of $5/1k applied at run-time.",
  },
  "perplexity-sonar-pro": {
    id: "perplexity-sonar-pro",
    provider: "perplexity",
    providerModelId: "sonar-pro",
    displayName: "Perplexity Sonar Pro",
    contextWindow: 200_000,
    pricePer1MInputUsd: 3,
    pricePer1MOutputUsd: 15,
    pricePer1MCachedInputUsd: null,
    pricePer1MCacheWriteUsd: null,
    supportsToolCalling: true,
    supportsVision: false,
    webGrounded: true,
    notes: "Web-grounded inference (medium tier). Per-request flat fee of $10/1k.",
  },
};

// Per-request flat fees (not token-based)
export const PERPLEXITY_PER_REQUEST_USD: Record<string, number> = {
  "perplexity-sonar": 0.005, // $5 / 1000 requests
  "perplexity-sonar-pro": 0.01, // $10 / 1000 requests
};

// Convenience lookups
export function getModel(id: string): ModelInfo | null {
  return MODEL_REGISTRY[id] ?? null;
}

export function listModelsForPicker(): ModelInfo[] {
  return Object.values(MODEL_REGISTRY);
}
