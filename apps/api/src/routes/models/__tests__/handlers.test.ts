/**
 * Moe Studio B3 — GET /api/models catalog tests.
 *
 * Asserts the response shape contains the full v1.1 palette (12 entries
 * = 3 Anthropic + 1 OpenAI + 2 Gemini Vertex + 2 Groq + 2 Fireworks +
 * 2 Perplexity Sonar). webGrounded is only true on the Perplexity
 * entries; supportsToolCalling is true across the board (v1 has no
 * tool loop; the flag is future-proofing for v1.5).
 *
 * Pure unit test against MODEL_REGISTRY — no Fastify boot.
 */

import { describe, expect, it } from "vitest";
import { MODEL_REGISTRY } from "../../../lib/model-registry.js";

describe("MODEL_REGISTRY (powers GET /api/models)", () => {
  // Wave AC2 (Fireworks image-gen) added image-generation entries with
  // kind: "image". Original text-LLM assertions filter on the text-LLM
  // subset so the v1.1 palette invariants stay pinned.
  const textModels = Object.values(MODEL_REGISTRY).filter(
    (m) => (m as { kind?: string }).kind !== "image"
  );
  const imageModels = Object.values(MODEL_REGISTRY).filter(
    (m) => (m as { kind?: string }).kind === "image"
  );

  it("contains the v1.1 palette of 12 text-LLM entries", () => {
    expect(textModels).toHaveLength(12);
  });

  it("breaks down to 3 Anthropic + 1 OpenAI + 2 Gemini + 2 Groq + 2 Fireworks + 2 Perplexity (text)", () => {
    const counts: Record<string, number> = {};
    for (const m of textModels) {
      counts[m.provider] = (counts[m.provider] ?? 0) + 1;
    }
    expect(counts).toEqual({
      anthropic: 3,
      openai: 1,
      gemini: 2,
      groq: 2,
      fireworks: 2,
      perplexity: 2,
    });
  });

  it("includes Claude Sonnet 5 with the current Anthropic API alias and pricing", () => {
    const model = MODEL_REGISTRY["claude-sonnet-5"];
    expect(model.provider).toBe("anthropic");
    expect(model.providerModelId).toBe("claude-sonnet-5");
    expect(model.displayName).toBe("Claude Sonnet 5");
    expect(model.contextWindow).toBe(1_000_000);
    // Standard pricing, straight from Anthropic's published pricing table.
    // The $2/$10 rate launched as introductory pricing through 2026-08-31; the
    // scheduled 2026-09-01 increase to $3/$15 was cancelled and $2/$10 is now
    // the standard price. These constants drive every cost and credit figure
    // we report, so $3/$15 here would over-report Sonnet 5 spend by ~50%.
    expect(model.pricePer1MInputUsd).toBe(2);
    expect(model.pricePer1MOutputUsd).toBe(10);
    expect(model.pricePer1MCachedInputUsd).toBe(0.2);
    expect(model.pricePer1MCacheWriteUsd).toBe(2.5);
    expect(model.supportsVision).toBe(true);
  });

  it("flags exactly the two Perplexity entries as webGrounded", () => {
    const webGrounded = textModels.filter((m) => m.webGrounded);
    expect(webGrounded).toHaveLength(2);
    expect(webGrounded.every((m) => m.provider === "perplexity")).toBe(true);
  });

  it("excludes Fireworks-hosted Llama 3.3 70B (the no-tool-calling variant)", () => {
    const ids = Object.keys(MODEL_REGISTRY);
    expect(ids).toContain("llama-3.3-70b-versatile");
    expect(ids.some((id) => id.startsWith("fireworks") && id.includes("llama"))).toBe(false);
  });

  it("every text entry passes the supportsToolCalling future-proof gate", () => {
    for (const m of textModels) {
      expect(m.supportsToolCalling).toBe(true);
    }
  });

  it("every text entry carries finite, non-negative pricing", () => {
    for (const m of textModels) {
      expect(Number.isFinite(m.pricePer1MInputUsd)).toBe(true);
      expect(Number.isFinite(m.pricePer1MOutputUsd)).toBe(true);
      expect(m.pricePer1MInputUsd).toBeGreaterThanOrEqual(0);
      expect(m.pricePer1MOutputUsd).toBeGreaterThanOrEqual(0);
    }
  });

  it("Wave AC2 added image-generation entries (Fireworks)", () => {
    // At least one image entry expected after AC2 lands.
    expect(imageModels.length).toBeGreaterThan(0);
    for (const m of imageModels) {
      expect(m.provider).toBe("fireworks");
    }
  });
});
