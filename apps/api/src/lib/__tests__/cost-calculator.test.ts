/**
 * cost-calculator.test.ts — Moe Studio B2.
 *
 * One case per provider in the v1.1 palette, plus the per-request fee
 * branch for Perplexity and the unknown-model error.
 */

import { describe, expect, it } from "vitest";
import { computeCostUsd } from "../cost-calculator.js";

const CLOSE = 1e-9; // floating-point tolerance for sub-cent math

describe("computeCostUsd — Anthropic", () => {
  it("Sonnet 4.6 with cached input only", () => {
    // 1M input total (200k cached) + 500k output, no cache write.
    // uncached = 800k * $3/M = $2.40
    // cached = 200k * $0.30/M = $0.06
    // output = 500k * $15/M = $7.50
    // total = $9.96
    const cost = computeCostUsd("claude-sonnet-4-6", {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cachedInputTokens: 200_000,
    });
    expect(cost).toBeCloseTo(9.96, 6);
  });

  it("Sonnet 4.6 with cache creation tokens", () => {
    // 100k uncached input + 50k cache creation + 10k output
    // input = 100k * $3/M = $0.30
    // cache write = 50k * $3.75/M = $0.1875
    // output = 10k * $15/M = $0.15
    // total = $0.6375
    const cost = computeCostUsd("claude-sonnet-4-6", {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheCreationInputTokens: 50_000,
    });
    expect(cost).toBeCloseTo(0.6375, 6);
  });

  it("Sonnet 5 — full rate card ($2 / $10, cache write $2.50, cache hit $0.20)", () => {
    // 1M input total (200k cached) + 50k cache creation + 500k output.
    // uncached input = 800k * $2/M   = $1.60
    // cached input   = 200k * $0.20/M = $0.04
    // cache write    = 50k  * $2.50/M = $0.125
    // output         = 500k * $10/M   = $5.00
    // total = $6.765 exactly
    const cost = computeCostUsd("claude-sonnet-5", {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cachedInputTokens: 200_000,
      cacheCreationInputTokens: 50_000,
    });
    expect(cost).toBeCloseTo(6.765, 9);
  });

  it("Haiku 4.5 simple input/output", () => {
    // 1M in * $1/M + 1M out * $5/M = $6.00 (Anthropic's published Haiku 4.5
    // rate — the prior $0.80/$4 was Haiku 3.5's card, corrected here)
    const cost = computeCostUsd("claude-haiku-4-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(6, 6);
  });
});

describe("computeCostUsd — OpenAI", () => {
  it("GPT-4o with cached input", () => {
    // 1M input (300k cached) + 200k output
    // uncached = 700k * $2.50/M = $1.75
    // cached = 300k * $1.25/M = $0.375
    // output = 200k * $10/M = $2.00
    // total = $4.125
    const cost = computeCostUsd("gpt-4o", {
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      cachedInputTokens: 300_000,
    });
    expect(cost).toBeCloseTo(4.125, 6);
  });

  it("GPT-4o ignores cacheCreationInputTokens (no cache write pricing)", () => {
    // 100k uncached input + 50k cache creation (ignored) + 0 output
    // input = 100k * $2.50/M = $0.25
    // cache write = 0 (pricePer1MCacheWriteUsd is null)
    const cost = computeCostUsd("gpt-4o", {
      inputTokens: 100_000,
      outputTokens: 0,
      cacheCreationInputTokens: 50_000,
    });
    expect(cost).toBeCloseTo(0.25, 6);
  });
});

describe("computeCostUsd — Gemini", () => {
  it("2.5 Flash uncached", () => {
    // 1M in * $0.30/M + 100k out * $2.50/M = $0.55
    const cost = computeCostUsd("gemini-2.5-flash", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
    });
    expect(cost).toBeCloseTo(0.55, 6);
  });

  it("2.5 Pro with cached input", () => {
    // 1M in (500k cached) + 100k out
    // uncached = 500k * $1.25/M = $0.625
    // cached = 500k * $0.125/M = $0.0625
    // output = 100k * $10/M = $1.00
    // total = $1.6875
    const cost = computeCostUsd("gemini-2.5-pro", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cachedInputTokens: 500_000,
    });
    expect(cost).toBeCloseTo(1.6875, 6);
  });
});

describe("computeCostUsd — Groq", () => {
  it("Llama 3.3 70B (no cache pricing — falls back to input rate)", () => {
    // cachedInputTokens supplied but pricePer1MCachedInputUsd is null
    // → cached priced at the base input rate.
    // 1M in (300k cached, priced same as uncached) + 100k out
    // input = 1M * $0.59/M = $0.59
    // output = 100k * $0.79/M = $0.079
    // total = $0.669
    const cost = computeCostUsd("llama-3.3-70b-versatile", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cachedInputTokens: 300_000,
    });
    expect(cost).toBeCloseTo(0.669, 6);
  });

  it("Llama 3.1 8B simple", () => {
    // 1M in * $0.05/M + 1M out * $0.08/M = $0.13
    const cost = computeCostUsd("llama-3.1-8b-instant", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.13, 6);
  });
});

describe("computeCostUsd — Fireworks", () => {
  it("DeepSeek V4 Pro with cached input", () => {
    // 1M in (200k cached) + 100k out
    // uncached = 800k * $1.32/M = $1.056
    // cached = 200k * $0.044/M = $0.0088
    // output = 100k * $3.96/M = $0.396
    // total = $1.4608
    const cost = computeCostUsd("fireworks-deepseek-v4-pro", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cachedInputTokens: 200_000,
    });
    expect(cost).toBeCloseTo(1.4608, 6);
  });

  it("Kimi K2.6 uncached", () => {
    // 1M in * $0.95/M + 100k out * $4/M = $1.35
    const cost = computeCostUsd("fireworks-kimi-k2-6", {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
    });
    expect(cost).toBeCloseTo(1.35, 6);
  });
});

describe("computeCostUsd — Perplexity", () => {
  it("Sonar adds $0.005 per-request fee on top of token cost", () => {
    // 100k in * $1/M + 50k out * $1/M = $0.15 token cost
    // + $0.005 per-request fee
    // = $0.155
    const cost = computeCostUsd("perplexity-sonar", {
      inputTokens: 100_000,
      outputTokens: 50_000,
    });
    expect(cost).toBeCloseTo(0.155, 6);
  });

  it("Sonar Pro adds $0.010 per-request fee", () => {
    // 100k in * $3/M + 50k out * $15/M = $0.30 + $0.75 = $1.05
    // + $0.010 per-request fee
    // = $1.06
    const cost = computeCostUsd("perplexity-sonar-pro", {
      inputTokens: 100_000,
      outputTokens: 50_000,
    });
    expect(cost).toBeCloseTo(1.06, 6);
  });

  it("Sonar with zero tokens still charges per-request fee", () => {
    const cost = computeCostUsd("perplexity-sonar", {
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(cost).toBeCloseTo(0.005, 6);
  });
});

describe("computeCostUsd — error handling", () => {
  it("throws on unknown model id", () => {
    expect(() => computeCostUsd("does-not-exist", { inputTokens: 10, outputTokens: 10 })).toThrow(
      /Unknown model: does-not-exist/
    );
  });

  it("clamps negative uncached input (cached > total) to zero", () => {
    // Edge case: if a provider reports cachedInputTokens > inputTokens,
    // we should not produce a negative uncached cost contribution.
    const cost = computeCostUsd("claude-sonnet-4-6", {
      inputTokens: 100,
      outputTokens: 0,
      cachedInputTokens: 500, // bogus: exceeds inputTokens
    });
    // uncached = max(0, 100 - 500) = 0
    // cached = 500 * $0.30/M = 0.00015
    expect(cost).toBeGreaterThanOrEqual(0);
    expect(cost).toBeCloseTo(0.00015, 9);
    expect(Math.abs(cost - 0.00015)).toBeLessThan(CLOSE);
  });
});
