// The models Moe can run on (open models, and OpenAI's gpt-6 family), with their host ids and prices (US$ per million tokens).
// Prices: Fireworks standard serverless (docs.fireworks.ai/serverless/pricing) and Together (/v1/models), read 2026-09-11.
// OpenRouter ids and prices: its public model listing (openrouter.ai/api/v1/models), read 2026-10-16 (Claude Sonnet 5.5:
// 2026-11-04). A call there is metered at what OpenRouter reports it charged (llm.ts), these prices only when it reports nothing.
// `lab` is who trained the model: the citation checker must come from a different lab than the model it checks.

import type { Budget, Depth } from "./agent.js";
import {
  BUDGET_DEPTHS,
  BUDGET_LIMITS,
  MONEY_KEYS,
  budgetKey,
  turnAllowanceUsdOf,
  turnBoundaryUsdOf,
} from "@simplesurface/shared";
import { defineModel, defineNumber } from "../moe-content/store.js";

export type Lab = "moonshot" | "deepseek" | "minimax" | "zhipu" | "openai" | "anthropic";
// A model's hosts are tried in the order listed: the first is primary, each next one is a fallback (withdrawn hosts and
// hosts with no key skipped). OpenRouter is always last: it routes to other hosts, so it is the host of last resort.
export type Host = "fireworks" | "together" | "openai" | "groq" | "openrouter";
export type Price = { in: number; cached: number; out: number };

export type ModelInfo = {
  label: string;
  lab: Lab;
  /**
   * `body` adds host-specific request fields (e.g. how to turn a model's thinking down on that host). `withdrawn`
   * (the date the host stopped serving the model) keeps the entry for the model registry's ids and prices, but no
   * call goes there: a fallback that can only answer "404 Model not found" hides what really went wrong.
   */
  hosts: Partial<
    Record<Host, { id: string; price: Price; body?: Record<string, unknown>; withdrawn?: string }>
  >;
  /** Vendor-recommended sampling for agentic work; the rest of our calls use the same. */
  temperature: number;
  /**
   * The reasoning effort sent to OpenRouter when a call names none (llm.ts callHost). OpenRouter routes to many hosts,
   * each with its own default. For a model with another primary host it is the effort the model runs at there, so a
   * call that falls over thinks as it does on the primary; only where that default is known. For a model on OpenRouter
   * alone it is an effort chosen for it, where the model's own default is too slow (kimi-k3.1-pro). A call's own effort,
   * the model's `body` and a caller's hostBody still win.
   */
  backupEffort?: "low" | "medium" | "high";
  /**
   * True when the model reads images on its primary host (the design check sends it drawn pages). Only where this file
   * documents it; the Bench contract refuses a `model:slides_review.*` pick without it. A fallback host may not (see
   * image-reader below: Together does not serve GLM with vision).
   */
  vision?: true;
};

/** The chat voice's model on Groq: VOICE_MODEL (deploy/cloudbuild.yaml sets openai/gpt-oss-120b), else gpt-oss-20b. */
const GROQ_VOICE_ID = process.env.VOICE_MODEL?.trim() || "openai/gpt-oss-20b";

/**
 * Groq's published prices for the open models the chat voice may run on (US$ per million tokens), so a call is metered
 * at the rate of the model VOICE_MODEL actually names. Read 2026-10-21 from each model's page:
 *   console.groq.com/docs/model/openai/gpt-oss-20b    $0.075 in, $0.037 cached, $0.30 out
 *   console.groq.com/docs/model/openai/gpt-oss-120b   $0.15 in, $0.075 cached, $0.60 out
 *   console.groq.com/docs/model/qwen/qwen3.8-27b      $0.80 in, $4.00 out; no cached price listed, so cached tokens are
 *                                                     priced at the input rate (never under-recorded)
 */
export const GROQ_VOICE_PRICES: Readonly<Record<string, Price>> = {
  "openai/gpt-oss-20b": { in: 0.075, cached: 0.037, out: 0.3 },
  "openai/gpt-oss-120b": { in: 0.15, cached: 0.075, out: 0.6 },
  "qwen/qwen3.8-27b": { in: 0.8, cached: 0.8, out: 4.0 },
};

/**
 * The file box's price (apps/file-box on Cloud Run, request-billed): the size it is deployed at
 * (deploy/file-box/cloudbuild-file-box.yaml `--cpu`, `--memory`) and Cloud Run's list rates for that size, the Tier 2
 * rates asia-south1 is assumed to bill at (check the console's Cloud Run SKUs if the bill disagrees). The box's own
 * compute is metered like a model call (file-maker/loop.ts boxUsd). A CI test fails when the deployed size changes
 * and this entry does not (file-maker/__tests__/box-price.test.ts): change the size and the price together.
 */
export const FILE_BOX_PRICE = {
  cpu: 1,
  memoryGiB: 2,
  usdPerVcpuSecond: 0.0000336,
  usdPerGiBSecond: 0.0000035,
} as const;

/** One box instance-second at its deployed size, in US$. */
export const FILE_BOX_USD_PER_SECOND =
  FILE_BOX_PRICE.cpu * FILE_BOX_PRICE.usdPerVcpuSecond +
  FILE_BOX_PRICE.memoryGiB * FILE_BOX_PRICE.usdPerGiBSecond;

/**
 * The price of a Groq voice model: its published price, or, for an id with none above, the highest known on each of
 * in, cached and out, so a model added by env before its price is here is over- rather than under-recorded.
 */
export function groqVoicePrice(id: string): Price {
  const known = GROQ_VOICE_PRICES[id];
  if (known) return { ...known };
  const all = Object.values(GROQ_VOICE_PRICES);
  return {
    in: Math.max(...all.map((p) => p.in)),
    cached: Math.max(...all.map((p) => p.cached)),
    out: Math.max(...all.map((p) => p.out)),
  };
}

/**
 * OpenRouter's routing to the provider with the highest measured throughput (openrouter.ai/docs/guides/routing/
 * provider-selection, "Provider Sorting", read 2026-12-09). llm.ts merges it into OPENROUTER_BODY's provider
 * preferences, so the data policy still holds. A provider's priority endpoint of an open-weight model ("fast", "turbo")
 * takes part in this sort and is billed at its own price (openrouter.ai/docs/guides/features/service-tiers).
 */
const FASTEST_PROVIDER: { provider: { sort: "price" | "throughput" | "latency" } } = {
  provider: { sort: "throughput" },
};

/**
 * The OpenAI service tiers the meter prices: "default" is Standard processing, "fast" is Fast mode. A request asks for a
 * tier in its `service_tier` field, and the reply's `service_tier` names the tier that served it, which may differ: Fast
 * traffic that ramps too fast is served at Standard speed and billed at Standard rates, and the reply then says
 * "default" (developers.openai.com/api/docs/guides/priority-processing, "Fast mode", read 2026-12-09). Fast was called
 * Priority until 30 Jul 2026, and "priority" is still accepted and still reported for older models, so it reads as fast.
 */
export type ServiceTier = "default" | "fast";
export function serviceTierOf(v: unknown): ServiceTier | null {
  if (v === "fast" || v === "priority") return "fast";
  return v === "default" ? "default" : null;
}

/**
 * OpenAI's price per service tier, by model id (developers.openai.com/api/docs/pricing, read 2026-12-09, short context:
 * gpt-6.1-sol Standard $2 in, $0.10 cached, $10 out; Fast $4, $0.20, $20). An OpenAI call is metered at the tier its
 * reply reports, else the tier it asked for, else its registry price (servedPrice).
 */
export const OPENAI_TIER_PRICES: Readonly<Record<string, Readonly<Record<ServiceTier, Price>>>> = {
  "gpt-6.1-sol": {
    default: { in: 2.0, cached: 0.1, out: 10.0 },
    fast: { in: 4.0, cached: 0.2, out: 20.0 },
  },
};

/**
 * The price one call is metered at: on the openai host, the price of the tier the reply reports (`reported`), else of
 * the tier the request asked for (`asked`), when OPENAI_TIER_PRICES has it for this id; else the registry's `listed`
 * price. A call that names no tier and gets a reply that names none, or "default", costs what it always did.
 */
export function servedPrice(
  host: Host,
  id: string,
  listed: Price,
  asked: unknown,
  reported: unknown
): Price {
  const tiers = host === "openai" ? OPENAI_TIER_PRICES[id] : undefined;
  const tier = serviceTierOf(reported) ?? serviceTierOf(asked);
  return (tiers && tier && tiers[tier]) || listed;
}

export const MODELS = {
  "kimi-k3": {
    label: "Kimi K3",
    lab: "moonshot",
    temperature: 1.0,
    hosts: {
      fireworks: {
        id: "accounts/fireworks/models/kimi-k3",
        price: { in: 3.0, cached: 0.3, out: 15.0 },
      },
      together: { id: "moonshotai/Kimi-K3", price: { in: 3.0, cached: 0.3, out: 15.0 } },
      openrouter: {
        id: "moonshotai/kimi-k3",
        price: { in: 0.304, cached: 0.21, out: 12.294 },
      },
    },
  },
  "deepseek-v4-pro": {
    label: "DeepSeek V4 Pro",
    lab: "deepseek",
    temperature: 0.6,
    // Together serves it with the model's own default effort, "low", which adds nothing to the prompt (its encoding,
    // huggingface.co/deepseek-ai/DeepSeek-V4-Pro-0813 encoding/README.md: "high" and "max" put a "Reasoning Effort:
    // Absolute maximum…" / "Beyond maximum…" text before the system prompt). Sent nothing, OpenRouter's hosts thought
    // far longer: 12-26 Nov, a round that fell over to it wrote ~16,000 tokens (3 of 5 on live hit the 16,000 cap),
    // 8.2¢ against 1.7¢, and the turn took 207 s against 33 s (median).
    backupEffort: "low",
    hosts: {
      // Together only: Fireworks withdrew this model (404) on 2026-09-26. Its entry stays for the registry's ids.
      together: {
        id: "deepseek-ai/DeepSeek-V4-Pro-0813",
        price: { in: 1.32, cached: 0.13, out: 3.96 },
      },
      fireworks: {
        id: "accounts/fireworks/models/deepseek-v4-pro-0813",
        price: { in: 1.32, cached: 0.044, out: 3.96 },
        withdrawn: "2026-09-26",
      },
      openrouter: {
        id: "deepseek/deepseek-v4-pro-0813",
        price: { in: 1.32, cached: 0.044, out: 3.96 },
      },
    },
  },
  "minimax-m3": {
    label: "MiniMax M3",
    lab: "minimax",
    temperature: 0.6,
    hosts: {
      fireworks: {
        id: "accounts/fireworks/models/minimax-m3",
        price: { in: 0.3, cached: 0.06, out: 1.2 },
      },
      together: { id: "MiniMaxAI/MiniMax-M3", price: { in: 0.3, cached: 0.06, out: 1.2 } },
      openrouter: { id: "minimax/minimax-m3", price: { in: 0.3, cached: 0.06, out: 1.2 } },
    },
  },
  "glm-5.3": {
    label: "GLM-5.3",
    lab: "zhipu",
    temperature: 0.6,
    hosts: {
      fireworks: {
        id: "accounts/fireworks/models/glm-5p3",
        price: { in: 1.4, cached: 0.26, out: 4.4 },
      },
      together: { id: "zai-org/GLM-5.3", price: { in: 1.4, cached: 0.26, out: 4.4 } },
      openrouter: { id: "z-ai/glm-5.3", price: { in: 0.079, cached: 0.078, out: 4.8 } },
    },
  },
  "glm-5.3-flash": {
    label: "GLM-5.3 Flash",
    lab: "zhipu",
    temperature: 0.6,
    // Reads images on Fireworks and OpenRouter (see image-reader below); the design check's model since it began.
    vision: true,
    hosts: {
      fireworks: {
        id: "accounts/fireworks/models/glm-5p3-flash",
        price: { in: 0.15, cached: 0.03, out: 0.5 },
      },
      together: { id: "zai-org/GLM-5.3-Flash", price: { in: 0.15, cached: 0.03, out: 0.5 } },
      openrouter: { id: "z-ai/glm-5.3-flash", price: { in: 0.15, cached: 0.03, out: 0.5 } },
    },
  },
  "deepseek-v4-flash": {
    label: "DeepSeek V4 Flash",
    lab: "deepseek",
    temperature: 0.6,
    hosts: {
      // Fireworks withdrew this model (404) on 2026-09-26; its entry stays for the registry's ids. Together answers 400
      // endpoint_not_configured for it at least since 2026-11-03 (read 2026-11-12: its model list offers only V4.1
      // Flash). Together stays listed first because the research loop service (probe0, engine runs) has no OpenRouter
      // key; on the API, llm.ts fails over to OpenRouter on that 400 and asks Together last for this model for an hour.
      together: {
        id: "deepseek-ai/DeepSeek-V4-Flash-0731",
        price: { in: 0.14, cached: 0.03, out: 0.28 },
      },
      fireworks: {
        id: "accounts/fireworks/models/deepseek-v4-flash-0731",
        price: { in: 0.22, cached: 0.007, out: 0.66 },
        withdrawn: "2026-09-26",
      },
      openrouter: {
        id: "deepseek/deepseek-v4-flash-0731",
        price: { in: 0.0058, cached: 0.0058, out: 1.28 },
      },
    },
  },
  // OpenAI models, called directly on api.openai.com with the key from the secret openai-api-key (CEO, 16 Oct: Claude is
  // out of Moe, OpenAI models in). Prices: developers.openai.com/api/docs/pricing, standard tier, read 2026-10-16.
  // gpt-6.1-sol is positioned for coding, data analysis and agent work, gpt-6-luna for high-volume routine tasks. These
  // models take only their default temperature (a call that sends one is refused, llm.ts sends none), a reasoning
  // effort of low to xhigh, and function tools only on the Responses API (llm.ts wireFor).
  // It reads images (17 Nov: openrouter.ai/api/v1/models lists openai/gpt-6.1-sol with input_modalities file, image,
  // text; llm.ts sends a picture as an input_image part), so simpleslides' fixer gets the slide's picture.
  "gpt-6.1-sol": {
    label: "GPT-6.1 Sol",
    lab: "openai",
    temperature: 1.0,
    vision: true,
    hosts: { openai: { id: "gpt-6.1-sol", price: OPENAI_TIER_PRICES["gpt-6.1-sol"].default } },
  },
  "gpt-6-sol": {
    label: "GPT-6 Sol",
    lab: "openai",
    temperature: 1.0,
    hosts: { openai: { id: "gpt-6-sol", price: { in: 2.0, cached: 0.2, out: 10.0 } } },
  },
  "gpt-6-luna": {
    label: "GPT-6 Luna",
    lab: "openai",
    temperature: 1.0,
    hosts: { openai: { id: "gpt-6-luna", price: { in: 0.1, cached: 0.01, out: 0.5 } } },
  },
  // Claude Sonnet 5.5, on OpenRouter only (Moe's llm.ts has no Anthropic host; a call there is metered at what OpenRouter
  // charged). Id and prices: openrouter.ai/api/v1/models, read 2026-11-04 (anthropic/claude-sonnet-5.5: $2 in, $0.10
  // cache read, $10 out per million; text, image and file in; tools yes). Not a tier default: it is here so the Bench can
  // be given it (`model:<step>.<tier>`). The listing does not offer a temperature for it (OpenRouter drops one that is
  // sent), so none is keyed in llm.ts. It reads images, so it may be the design check's eyes.
  "claude-sonnet-5.5": {
    label: "Claude Sonnet 5.5",
    lab: "anthropic",
    temperature: 1.0,
    vision: true,
    hosts: {
      openrouter: {
        id: "anthropic/claude-sonnet-5.5",
        price: { in: 2.0, cached: 0.1, out: 10.0 },
      },
    },
  },
  // The image reader: writes out what an attached image shows, as text Moe can cite. Not a research model: listed
  // after the others so a registry model on these ids still maps to its own entry above. GLM-5.3 Flash reads images on
  // Fireworks (the slide review uses it too, slide-maker/visual-review.ts; 'none' effort is refused there). Together does not serve GLM with vision, so
  // the fallback host runs Qwen3.5 9B (docs.together.ai/docs/serverless/models, vision table, read 2026-10-06:
  // "Qwen/Qwen3.5-9B", $0.17 in / $0.25 out), with thinking off as together.ai/models/qwen3-5-9b documents.
  "image-reader": {
    label: "Image reader",
    lab: "zhipu",
    temperature: 0.2,
    vision: true,
    hosts: {
      fireworks: {
        id: "accounts/fireworks/models/glm-5p3-flash",
        price: { in: 0.15, cached: 0.03, out: 0.5 },
        body: { reasoning_effort: "low" },
      },
      together: {
        id: process.env.MOE_IMAGE_READER_BACKUP_MODEL?.trim() || "Qwen/Qwen3.5-9B",
        price: { in: 0.17, cached: 0.17, out: 0.25 },
        body: { chat_template_kwargs: { enable_thinking: false } },
      },
      // GLM-5.3 Flash takes images on OpenRouter too (listing 2026-10-16: input text, image, video).
      openrouter: {
        id: "z-ai/glm-5.3-flash",
        price: { in: 0.15, cached: 0.03, out: 0.5 },
        body: { reasoning: { effort: "low" } },
      },
    },
  },
  // The chat voice on Groq (moe-next/voice.ts): VOICE_PROVIDER=groq with GROQ_API_KEY, as deployed. Open-weight
  // models only; VOICE_MODEL picks one. The default, gpt-oss-20b, keeps its reasoning low and out of the reply
  // (console.groq.com/docs/reasoning, read 2026-10-14: reasoning_effort low|medium|high, include_reasoning false;
  // reasoning_format is not supported there). Price: the model VOICE_MODEL names (GROQ_VOICE_PRICES above).
  "voice-groq": {
    label: "Chat voice (Groq)",
    lab: "openai",
    temperature: 0.3,
    hosts: {
      groq: {
        id: GROQ_VOICE_ID,
        price: groqVoicePrice(GROQ_VOICE_ID),
        body: GROQ_VOICE_ID.startsWith("openai/gpt-oss")
          ? { reasoning_effort: "low", include_reasoning: false }
          : {},
      },
    },
  },
  // Fast-inference models for the latency bake-off (9 Dec 2026): served at high throughput on hosts we already hold keys
  // for. No tier default names them: they are here so the Bench can give one to a step (`model:<step>.<tier>`). Listed
  // last, so a lookup by host id (free-form/section.ts loopUsd) still finds the entries above first: two ids are
  // shared (z-ai/glm-5.3, and openai/gpt-oss-120b when VOICE_MODEL names it).
  // Claude Haiku 5.5, on OpenRouter only. openrouter.ai/api/v1/models/anthropic/claude-haiku-5.5/endpoints, read
  // 2026-12-09: $0.10 in, $0.01 cache read, $0.50 out per million on all five endpoints (Anthropic, Vertex, Bedrock,
  // Azure, Claude on AWS); text, image and file in; tools, response_format and reasoning_effort; no throughput figure.
  // Like Sonnet 5.5 it takes no temperature (OpenRouter drops the one llm.ts sends). OpenRouter is its only host, so
  // there is no primary for a fallback to match: no backupEffort.
  "claude-haiku-5.5": {
    label: "Claude Haiku 5.5",
    lab: "anthropic",
    temperature: 1.0,
    vision: true,
    hosts: {
      openrouter: {
        id: "anthropic/claude-haiku-5.5",
        price: { in: 0.1, cached: 0.01, out: 0.5 },
        body: FASTEST_PROVIDER,
      },
    },
  },
  // gpt-oss-120b (OpenAI's open-weight model) on Groq. console.groq.com/docs/model/openai/gpt-oss-120b, read 2026-12-09:
  // "~500 tps"; $0.33 in, $0.17 cached, $0.71 out; 131,072 context, 65,536 output; text in only; tool use (no parallel
  // calls) and JSON object mode; reasoning_effort low, medium or high. OpenAI recommends temperature 1.0
  // (github.com/openai/gpt-oss README, "Recommended Sampling Parameters"); neither it nor Groq says what effort the model
  // runs at when none is sent, so it has no backupEffort. Its fallback is OpenRouter, routed to the fastest provider:
  // openrouter.ai/api/v1/models/openai/gpt-oss-120b/endpoints (read 2026-12-09) prices it from $0.03 to $0.35 in,
  // $0 to $0.35 cached and $0.15 to $0.95 out; the highest of each is the price here, so it is never under-recorded.
  "gpt-oss-120b": {
    label: "gpt-oss-120b",
    lab: "openai",
    temperature: 1.0,
    hosts: {
      groq: { id: "openai/gpt-oss-120b", price: { in: 0.33, cached: 0.17, out: 0.71 } },
      openrouter: {
        id: "openai/gpt-oss-120b",
        price: { in: 0.35, cached: 0.35, out: 0.95 },
        body: FASTEST_PROVIDER,
      },
    },
  },
  // GLM-5.3 on OpenRouter only, routed to the fastest provider (the "glm-5.3" entry above goes to Fireworks first).
  // openrouter.ai/api/v1/models/z-ai/glm-5.3/endpoints, read 2026-12-09: 48 endpoints, from $0.07 to $2.10 in and $1.10
  // to $6.60 out; text in only; tools, response_format and reasoning_effort. The dearest are providers' priority ("fast")
  // endpoints, which a throughput sort is likeliest to reach; fireworks/fast is the highest on each of in, cached and out
  // ($2.10, $0.39, $6.60), so that is the price here. Temperature as the "glm-5.3" entry's default (its
  // `setting:llm.temperature_pct.glm-5.3` does not reach this entry). OpenRouter is its only host: no backupEffort.
  "glm-5.3-fastest": {
    label: "GLM-5.3 (fastest host)",
    lab: "zhipu",
    temperature: 0.6,
    hosts: {
      openrouter: {
        id: "z-ai/glm-5.3",
        price: { in: 2.1, cached: 0.39, out: 6.6 },
        body: FASTEST_PROVIDER,
      },
    },
  },
  // Round 2 of the latency bake-off (9 Dec 2026), listed last for the same reason as the three above.
  // Kimi K3.1 Pro (Moonshot's open-weight flagship), on OpenRouter only, routed to the fastest provider.
  // openrouter.ai/api/v1/models and openrouter.ai/api/v1/models/moonshotai/kimi-k3.1-pro/endpoints, read 2026-12-09:
  // 35 endpoints, from $0.24 to $4.60 in, $0.10 to $0.32 cached and $7.00 to $23.00 out; text, image and video in (its
  // model card, huggingface.co/moonshotai/Kimi-K3.1-Pro: "Modality: Text, Image"); tools and reasoning on every
  // endpoint, response_format on 31 of 35; no throughput figure. The highest of each is the price here (alibaba/prime
  // in and out, particle-ai/mxfp4/fast cached), so it is never under-recorded. Its card evaluates at temperature 1.0,
  // top-p 0.95 (the listing's default top-p). Its efforts are low, high and max, and its thinking can be turned off
  // (listing `reasoning`: supported_efforts max, high, low, none, not mandatory; card: `reasoning_effort` default
  // "max"). OpenRouter is its only host, so backupEffort carries no primary's default: it is chosen (CTO, 10 Dec). Every
  // call that names no effort is sent "high", one of Kimi's own levels, not left to run at max, the slowest and dearest:
  // a research round, and the look and the edit at their Bench effort 0 (switch.ts lookEffort, editEffort). The plan,
  // write and fix steps always send the Bench's effort; THINK_LESS's hostBody still turns thinking off.
  "kimi-k3.1-pro": {
    label: "Kimi K3.1 Pro",
    lab: "moonshot",
    temperature: 1.0,
    vision: true,
    backupEffort: "high",
    hosts: {
      openrouter: {
        id: "moonshotai/kimi-k3.1-pro",
        price: { in: 4.6, cached: 0.32, out: 23.0 },
        body: FASTEST_PROVIDER,
      },
    },
  },
  // GPT-6.1 Sol on OpenAI's Fast mode: the same model as "gpt-6.1-sol", asked for with `service_tier: "fast"` on chat
  // completions and the Responses API alike (developers.openai.com/api/docs/guides/priority-processing, read 2026-12-09:
  // "up to 2.5× faster speeds"; both APIs list "fast" among `service_tier`'s values). Priced at the Fast rate, metered at
  // the tier the reply reports (servedPrice): a call served at Standard is billed at Standard. Listed after
  // "gpt-6.1-sol", so a lookup by host id finds the Standard entry first.
  "gpt-6.1-sol-fast": {
    label: "GPT-6.1 Sol (Fast)",
    lab: "openai",
    temperature: 1.0,
    vision: true,
    hosts: {
      openai: {
        id: "gpt-6.1-sol",
        price: OPENAI_TIER_PRICES["gpt-6.1-sol"].fast,
        body: { service_tier: "fast" },
      },
    },
  },
} satisfies Record<string, ModelInfo>;

export type ModelKey = keyof typeof MODELS;

/** Cheap models used for side jobs, in order of preference. The checker is the first from another lab. */
const HELPERS: ModelKey[] = ["glm-5.3-flash", "deepseek-v4-flash"];
export function checkerFor(model: ModelKey): ModelKey {
  const lab = MODELS[model].lab;
  return HELPERS.find((h) => MODELS[h].lab !== lab) || "glm-5.3-flash";
}

/** Rewrites of failed claims are small edits, so a fast helper does them — never one from the checker's lab, so the
 *  checker is not grading its own lab's work. Prefers the research model's own lab (same habits of phrasing). The
 *  checker defaults to checkerFor(model); a tier passes the one it chose. */
export function fixerFor(model: ModelKey, checker: ModelKey = checkerFor(model)): ModelKey {
  const checkerLab = MODELS[checker].lab;
  const ok = HELPERS.filter((h) => MODELS[h].lab !== checkerLab);
  return ok.find((h) => MODELS[h].lab === MODELS[model].lab) || ok[0] || model;
}

export function costUsd(price: Price, inTok: number, cachedTok: number, outTok: number) {
  return ((inTok - cachedTok) * price.in + cachedTok * price.cached + outTok * price.out) / 1e6;
}

/* ───────────────────────── tiers ─────────────────────────
 * Two sets of picks for a whole chat turn, so one question is never answered half on one model set and half on another
 * (CEO, 16 Oct: one path, never a forked pathway; frontier closed models wherever the bench shows they pay off).
 * casual   = what Moe runs today; 12-20 slides within $1 of our cost per report.
 * serious  = frontier models on the steps that decide quality; 20-40 slides, may rise up to $4 (40+ slides need a
 *            sign-off, a separate card).
 * The tier is set per chat (moe_runs.tier, copied onto file_jobs.tier) and resolved once per turn (resolveTier). */

export type Tier = "casual" | "serious";
export const TIER_NAMES: readonly Tier[] = ["casual", "serious"];
export const DEFAULT_TIER: Tier = "casual";

/**
 * The steps a tier picks a model for. `check` is the citation checker; `slides_review` the design check's eyes (it reads
 * the drawn pages, so its pick must take images: ModelInfo.vision).
 */
export type TierStep =
  | "research"
  | "planner"
  | "update"
  | "voice"
  | "check"
  | "slides"
  | "maker"
  | "slides_review"
  // simpleslides step B (16 Nov): the HTML deck's planner, writer and fixer. The .pptx path keeps `slides`, so moving
  // the HTML deck to a frontier model moves no .pptx deck (its model, quote and cap stay as they were).
  | "slides_plan"
  | "slides_write"
  | "slides_fix"
  // simpleslides step D (16 Nov): the HTML deck's eyes. `slides_review` stays the .pptx design check's, so this pick moves
  // no .pptx deck; it reads the drawn pages, so it must take images (the contract), like `slides_review`.
  | "slides_look"
  // The HTML deck's editor (17 Nov): one call that tightens the written deck's wording only, after the pages are written
  // and before the look. A different lab from the writer, so it reads the deck with other eyes.
  | "slides_edit";

export type TierConfig = {
  models: Record<TierStep, ModelKey>;
  /**
   * The research budget per depth (agent.ts Budget). Code's boundary: the model never gets more than this. The content
   * store's defaults: read a budget through budgetFor.
   */
  budgets: Record<Depth, Budget>;
  /**
   * What a report on this tier is planned to cost us (US$), which sizes one turn's share (turnAllowanceUsd). Never shown
   * on screen. The content store's default: read it through turnAllowanceUsd / turnBoundaryUsd.
   */
  capUsd: number;
  /**
   * The Excel maker's limits for one file (file-maker/loop.ts): its cost cap in US$ of our cost, its time limit in ms,
   * and the output allowance of each model call. A frontier model thinks and writes more per call, so serious has more
   * of all three; casual's are the maker's original constants.
   */
  makerLimits: MakerLimits;
};

export type MakerLimits = { capUsd: number; timeMs: number; maxTokens: number };

/** casual budgets, as agent.ts held them before tiers. Each search costs 0.7¢ (Exa, up to 10 results) and a page read
 *  0.1-0.2¢, so reads are the cheap way to go deeper. Bake-off 1 (2026-09-11): searches were 25-70% of a run's cost. */
const CASUAL_BUDGETS: Record<Depth, Budget> = {
  quick: { rounds: 4, searches: 4, reads: 3, minutes: 2 },
  standard: { rounds: 10, searches: 10, reads: 8, minutes: 5 },
  deep: { rounds: 16, searches: 18, reads: 14, minutes: 8 },
  review: { rounds: 6, searches: 5, reads: 4, minutes: 3 },
};
/** A budget times `factor` on every limit, rounded to whole numbers (never below 1). */
export function scaleBudgets(budgets: Record<Depth, Budget>, factor: number) {
  const up = (n: number) => Math.max(1, Math.round(n * factor));
  return Object.fromEntries(
    (Object.entries(budgets) as [Depth, Budget][]).map(([d, b]) => [
      d,
      {
        rounds: up(b.rounds),
        searches: up(b.searches),
        reads: up(b.reads),
        minutes: up(b.minutes),
      },
    ])
  ) as Record<Depth, Budget>;
}

/** A budget asked for, held to what is allowed: whole numbers, never above it (the boundary), never below one. */
export function clampBudget(asked: Budget, allowed: Budget): Budget {
  const to = (a: number, max: number) => Math.max(1, Math.min(Math.round(a), max));
  return {
    rounds: to(asked.rounds, allowed.rounds),
    searches: to(asked.searches, allowed.searches),
    reads: to(asked.reads, allowed.reads),
    minutes: to(asked.minutes, allowed.minutes),
  };
}

export const TIERS: Record<Tier, TierConfig> = {
  casual: {
    models: {
      research: "deepseek-v4-pro",
      planner: "glm-5.3-flash",
      update: "glm-5.3-flash",
      voice: "deepseek-v4-flash",
      // The first helper from another lab than the research model (checkerFor).
      check: "glm-5.3-flash",
      slides: "deepseek-v4-pro",
      maker: "deepseek-v4-pro",
      slides_review: "glm-5.3-flash",
      // Frontier models on every tier (16 Oct): the HTML deck is planned, written and fixed on Sol on both tiers.
      slides_plan: "gpt-6.1-sol",
      slides_write: "gpt-6.1-sol",
      slides_fix: "gpt-6.1-sol",
      slides_look: "claude-sonnet-5.5",
      slides_edit: "claude-sonnet-5.5",
    },
    budgets: CASUAL_BUDGETS,
    capUsd: 1.0,
    makerLimits: { capUsd: 0.5, timeMs: 10 * 60_000, maxTokens: 24_000 },
  },
  serious: {
    models: {
      research: "gpt-6.1-sol",
      planner: "gpt-6.1-sol",
      update: "gpt-6.1-sol",
      voice: "gpt-6-luna",
      // A different lab from the research model (checkModelFor).
      check: "deepseek-v4-pro",
      slides: "gpt-6.1-sol",
      maker: "gpt-6.1-sol",
      // The same on both tiers, as before it was a step (the one image model the registry documents).
      slides_review: "glm-5.3-flash",
      slides_plan: "gpt-6.1-sol",
      slides_write: "gpt-6.1-sol",
      slides_fix: "gpt-6.1-sol",
      slides_look: "claude-sonnet-5.5",
      slides_edit: "claude-sonnet-5.5",
    },
    budgets: scaleBudgets(CASUAL_BUDGETS, 1.5),
    capUsd: 4.0,
    makerLimits: { capUsd: 1.5, timeMs: 20 * 60_000, maxTokens: 32_000 },
  },
};

/**
 * Each tier's model pick per step as the content store has it (`model:<step>.<tier>`): TIERS holds the defaults, and
 * the turn's content scope decides. Every caller reads a pick through modelFor / checkModelFor / pickFor.
 */
const PICKS = Object.fromEntries(
  TIER_NAMES.map((t) => [
    t,
    Object.fromEntries(
      (Object.keys(TIERS[t].models) as TierStep[]).map((s) => [
        s,
        defineModel<ModelKey>(`model:${s}.${t}`, TIERS[t].models[s]),
      ])
    ),
  ])
) as Record<Tier, Record<TierStep, () => ModelKey>>;

/**
 * The tier's pick for `step`, with no MOE_MODEL override (modelFor applies that to research). A stored pick that is not
 * a model this build knows (a version from before a model was removed, a hand-written row) gives the tier's default
 * rather than crashing every MODELS[...] read downstream (review of PR #915, finding 6).
 */
export const pickFor = (tier: Tier, step: TierStep): ModelKey => {
  const pick = PICKS[tier][step]();
  return Object.hasOwn(MODELS, pick) ? pick : TIERS[tier].models[step];
};

/**
 * Each tier's research budget per depth as the content store has it (`setting:budget.<tier>.<depth>.<limit>`, Joshua
 * 21 Oct: budgets are content): TIERS holds the defaults, and the turn's content scope decides. Every read of a budget
 * goes through budgetFor. defineNumber (store.ts) holds each read to the key's range as a whole number: the one clamp.
 */
const BUDGET_GETTERS = Object.fromEntries(
  TIER_NAMES.map((t) => [
    t,
    Object.fromEntries(
      BUDGET_DEPTHS.map((d) => [
        d,
        Object.fromEntries(
          BUDGET_LIMITS.map((l) => [l, defineNumber(budgetKey(t, d, l), TIERS[t].budgets[d][l])])
        ),
      ])
    ),
  ])
) as Record<Tier, Record<Depth, Record<keyof Budget, () => number>>>;

/** The research budget for `depth` on `tier`: the most a turn may use, as code holds it (a fresh object per call). */
export function budgetFor(tier: Tier, depth: Depth): Budget {
  const g = BUDGET_GETTERS[tier][depth];
  return { rounds: g.rounds(), searches: g.searches(), reads: g.reads(), minutes: g.minutes() };
}

/** The Excel maker's limits on `tier`. */
export const makerLimitsFor = (tier: Tier): MakerLimits => TIERS[tier].makerLimits;

/** `x` as a tier, or null when it is not one. */
export const asTier = (x: unknown): Tier | null =>
  typeof x === "string" && (TIER_NAMES as readonly string[]).includes(x) ? (x as Tier) : null;

/**
 * The tier for one turn, resolved once: an explicit one on the request (admin and bench use only; the route checks who
 * may send it), else the one stored on the chat, else MOE_TIER, else casual. An unknown value is skipped, never thrown.
 */
export function resolveTier(src: {
  explicit?: unknown;
  stored?: unknown;
  env?: string | undefined;
}): Tier {
  return (
    asTier(src.explicit) ??
    asTier(src.stored) ??
    asTier(src.env === undefined ? process.env.MOE_TIER?.trim() : src.env.trim()) ??
    DEFAULT_TIER
  );
}

/**
 * The model for one step of a turn on `tier`: the Bench's pick (`model:<step>.<tier>`), else the tier's default. The
 * Bench is the only owner of Moe's models (A4, 28 Oct): no admin default, no per-chat pin.
 *
 * MOE_MODEL (a model key) overrides the research step on every tier. It is a local-dev override only: it is unset on
 * staging and live (not in deploy/cloudbuild.yaml or deploy/expected-api-env.txt); never set it on a deployed service.
 */
export function modelFor(tier: Tier, step: TierStep): ModelKey {
  if (step === "research") {
    const env = process.env.MOE_MODEL?.trim();
    if (env && env in MODELS) return env as ModelKey;
  }
  return pickFor(tier, step);
}

/**
 * The citation checker for a turn: the tier's pick, unless it comes from the research model's own lab (an override of
 * the research model can cause that), then the first helper from another lab. The checker is never the author's lab.
 */
export function checkModelFor(tier: Tier, research: ModelKey): ModelKey {
  const pick = pickFor(tier, "check");
  return MODELS[pick].lab !== MODELS[research].lab ? pick : checkerFor(research);
}

/** What a model costs per token, as one number: input plus output US$ per million on its primary host (the first one
 *  not withdrawn). For ratios between models, never for billing (costUsd bills). */
export function blendedPriceOf(model: ModelKey): number {
  const p = primaryPriceOf(model);
  return p.in + p.out;
}

/** A model's US$ per million tokens on its primary host (the first one not withdrawn): for estimates, never billing. */
export function primaryPriceOf(model: ModelKey): Price {
  const hosts = MODELS[model].hosts as Partial<Record<Host, { price: Price; withdrawn?: string }>>;
  const host = (Object.keys(hosts) as Host[]).find((h) => !hosts[h]?.withdrawn);
  return host ? hosts[host]!.price : { in: 0, cached: 0, out: 0 };
}

/**
 * What one turn is expected to cost at most: the tier's per-report cap over the turns a report takes (casual 8,
 * serious 12; a serious report has more turns of smaller work). Stated in US$ of our cost. Never shown on screen.
 */
const TURNS_PER_REPORT: Record<Tier, number> = { casual: 8, serious: 12 };
/**
 * What one report may cost, in US$ of our cost, chats and files together (Joshua, 19 Oct: made real as a soft stop). Near
 * it the research stops starting rounds and Moe says plainly the report is at its budget; a file in the making is
 * never cut. Never shown as a price. The default of the content store's `setting:budget.report_ceiling_cents`: read it
 * through reportBudgetUsd().
 */
export const REPORT_BUDGET_USD = 4;
/** Code stops starting new research rounds once a turn's metered spend passes this many times its allowance. */
export const TURN_BOUNDARY_FACTOR = 2;

// The money numbers as the content store has them, in whole cents and percent (settings are integers); the defaults
// are the constants above, so an empty store gives the same numbers to the last bit.
const reportCeilingCents = defineNumber(MONEY_KEYS.reportCeilingCents, REPORT_BUDGET_USD * 100);
const allowanceCents = Object.fromEntries(
  TIER_NAMES.map((t) => [t, defineNumber(MONEY_KEYS.allowanceCents(t), TIERS[t].capUsd * 100)])
) as Record<Tier, () => number>;
const turnsPerReport = Object.fromEntries(
  TIER_NAMES.map((t) => [t, defineNumber(MONEY_KEYS.turnsPerReport(t), TURNS_PER_REPORT[t])])
) as Record<Tier, () => number>;
const boundaryPct = defineNumber(MONEY_KEYS.boundaryPct, TURN_BOUNDARY_FACTOR * 100);

/** What one report may cost (US$ of our cost), as the turn's content scope has it. */
export const reportBudgetUsd = (): number => reportCeilingCents() / 100;
export const turnAllowanceUsd = (tier: Tier) =>
  turnAllowanceUsdOf(allowanceCents[tier](), turnsPerReport[tier]());
export const turnBoundaryUsd = (tier: Tier) =>
  turnBoundaryUsdOf(allowanceCents[tier](), turnsPerReport[tier](), boundaryPct());
