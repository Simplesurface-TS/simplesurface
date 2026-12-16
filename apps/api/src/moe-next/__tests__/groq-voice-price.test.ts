/**
 * The chat voice on Groq is priced by the model it actually runs (VOICE_MODEL), at Groq's published
 * price, never at one fixed model's rate; an id with no published price is recorded at the highest known Groq voice
 * price, so spend is never under-recorded. models.ts reads the ids when it loads, so each case loads it afresh.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

async function freshModels(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("../models.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Groq voice prices", () => {
  it("voice-groq on gpt-oss-120b is priced at 120b's published rate, not 20b's", async () => {
    const { MODELS } = await freshModels({ VOICE_MODEL: "openai/gpt-oss-120b" });
    expect(MODELS["voice-groq"].hosts.groq.id).toBe("openai/gpt-oss-120b");
    expect(MODELS["voice-groq"].hosts.groq.price).toEqual({ in: 0.15, cached: 0.075, out: 0.6 });
  });

  it("the default (gpt-oss-20b) keeps its own published rate", async () => {
    const { MODELS } = await freshModels({ VOICE_MODEL: "" });
    expect(MODELS["voice-groq"].hosts.groq.id).toBe("openai/gpt-oss-20b");
    expect(MODELS["voice-groq"].hosts.groq.price).toEqual({ in: 0.075, cached: 0.037, out: 0.3 });
  });

  it("a model with no documented cached price is charged its input price for cached tokens", async () => {
    const { MODELS } = await freshModels({ VOICE_MODEL: "qwen/qwen3.8-27b" });
    expect(MODELS["voice-groq"].hosts.groq.price).toEqual({ in: 0.8, cached: 0.8, out: 4.0 });
  });

  it("an unknown VOICE_MODEL falls back to the highest known Groq voice price, never lower", async () => {
    const { MODELS, GROQ_VOICE_PRICES } = await freshModels({ VOICE_MODEL: "someone/new-model" });
    const price = MODELS["voice-groq"].hosts.groq.price;
    for (const known of Object.values(GROQ_VOICE_PRICES)) {
      expect(price.in).toBeGreaterThanOrEqual(known.in);
      expect(price.cached).toBeGreaterThanOrEqual(known.cached);
      expect(price.out).toBeGreaterThanOrEqual(known.out);
    }
  });
});
