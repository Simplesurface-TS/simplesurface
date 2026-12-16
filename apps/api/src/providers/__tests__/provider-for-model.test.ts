/**
 * PR-5 — provider-for-model factory tests.
 *
 * The factory maps a canonical MODEL_REGISTRY id → a concrete LlmProvider
 * pinned to that model's providerModelId, returning null for ids that have
 * no chat client (so the orchestrator falls back to the platform default and
 * `/api/models` can filter them out). Pure unit test — no Fastify boot.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isChatProvider,
  isModelExposable,
  isUserSelectableChatModel,
  modelExposureBlockReason,
  providerForModel,
} from "../provider-for-model.js";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";

describe("providerForModel", () => {
  it("returns null for null/undefined (no per-chat pin → platform default)", () => {
    expect(providerForModel(null)).toBeNull();
    expect(providerForModel(undefined)).toBeNull();
  });

  it("returns null for an unknown model id", () => {
    expect(providerForModel("not-a-real-model")).toBeNull();
  });

  it("resolves an Anthropic model to an anthropic provider + the dated providerModelId", () => {
    const resolved = providerForModel("claude-sonnet-4-6");
    expect(resolved).not.toBeNull();
    expect(resolved!.provider.name).toBe("anthropic");
    expect(resolved!.providerModelId).toBe(MODEL_REGISTRY["claude-sonnet-4-6"].providerModelId);
    expect(resolved!.modelId).toBe("claude-sonnet-4-6");
    expect(resolved!.compatibility.provider).toBe("anthropic");
    expect(resolved!.compatibility.rejectsEmptyTextBlocks).toBe(true);
    expect(resolved!.compatibility.supportsPromptCacheControl).toBe(true);
  });

  it("resolves an OpenAI model to an openai provider", () => {
    const resolved = providerForModel("gpt-4o");
    expect(resolved).not.toBeNull();
    expect(resolved!.provider.name).toBe("openai");
    expect(resolved!.providerModelId).toBe(MODEL_REGISTRY["gpt-4o"].providerModelId);
    expect(resolved!.compatibility.provider).toBe("openai");
    expect(resolved!.compatibility.supportsPromptCacheControl).toBe(false);
  });

  it("resolves DeepSeek V4 Pro to the Fireworks-primary open provider", () => {
    const resolved = providerForModel("fireworks-deepseek-v4-pro");
    expect(resolved).not.toBeNull();
    expect(resolved!.provider.name).toBe("fireworks");
    expect(resolved!.providerModelId).toBe(
      MODEL_REGISTRY["fireworks-deepseek-v4-pro"].providerModelId
    );
    expect(resolved!.compatibility.supportsForcedToolChoice).toBe(true);
  });

  it("returns null for a registry model whose provider has no chat client (gemini)", () => {
    // gemini is in the catalog but has no chat client in this codebase — it
    // must NOT be constructable, so the orchestrator never receives it.
    expect(providerForModel("gemini-2.5-flash")).toBeNull();
  });

  it("memoizes — same modelId returns the same resolved instance", () => {
    const a = providerForModel("claude-sonnet-4-6");
    const b = providerForModel("claude-sonnet-4-6");
    expect(a).toBe(b);
  });
});

describe("isUserSelectableChatModel", () => {
  it("is true for chat-client text models", () => {
    expect(isUserSelectableChatModel("claude-sonnet-4-6")).toBe(true);
    expect(isUserSelectableChatModel("claude-haiku-4-5")).toBe(true);
    expect(isUserSelectableChatModel("gpt-4o")).toBe(true);
    expect(isUserSelectableChatModel("fireworks-deepseek-v4-pro")).toBe(true);
  });

  it("is false for non-chat providers and unknown ids", () => {
    expect(isUserSelectableChatModel("gemini-2.5-flash")).toBe(false);
    expect(isUserSelectableChatModel("not-a-real-model")).toBe(false);
  });
});

describe("isChatProvider", () => {
  it("is true only for providers with a real chat client", () => {
    expect(isChatProvider("anthropic")).toBe(true);
    expect(isChatProvider("openai")).toBe(true);
    expect(isChatProvider("fireworks")).toBe(true);
  });

  it("is false for catalog providers with no chat client", () => {
    expect(isChatProvider("gemini")).toBe(false);
    expect(isChatProvider("groq")).toBe(false);
    expect(isChatProvider("perplexity")).toBe(false);
  });
});

describe("modelExposureBlockReason / isModelExposable (the footgun guard)", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.FIREWORKS_API_KEY;
    delete process.env.TOGETHER_API_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("blocks an unknown/orphaned model id", () => {
    expect(modelExposureBlockReason("not-a-real-model")).toBe("orphaned_model");
    expect(isModelExposable("not-a-real-model")).toBe(false);
  });

  it("blocks a model whose provider has no chat client (gemini)", () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant";
    process.env.OPENAI_API_KEY = "sk-openai";
    expect(modelExposureBlockReason("gemini-2.5-flash")).toBe("no_chat_client");
    expect(isModelExposable("gemini-2.5-flash")).toBe(false);
  });

  it("blocks a chat-wired model whose platform key is unset", () => {
    // openai has a chat client, but with OPENAI_API_KEY unset it must not be
    // exposable — this is the exact silent-failure the guard prevents.
    expect(modelExposureBlockReason("gpt-4o")).toBe("key_not_configured");
    expect(isModelExposable("gpt-4o")).toBe(false);
  });

  it("allows a chat-wired model once its key is configured", () => {
    process.env.OPENAI_API_KEY = "sk-openai";
    expect(modelExposureBlockReason("gpt-4o")).toBeNull();
    expect(isModelExposable("gpt-4o")).toBe(true);

    process.env.ANTHROPIC_API_KEY = "sk-ant";
    expect(modelExposureBlockReason("claude-sonnet-4-6")).toBeNull();

    process.env.FIREWORKS_API_KEY = "fw-key";
    expect(modelExposureBlockReason("fireworks-deepseek-v4-pro")).toBeNull();
    expect(isModelExposable("claude-sonnet-4-6")).toBe(true);
  });
});
