/**
 * Tests for provider gateway guardrails (Phase B5).
 *
 * Locks the v1.1-Q8 compliance contract: Fireworks Response API
 * requests MUST go out with `store: false` regardless of what the
 * body builder produced. A regression here is a privacy / compliance
 * issue, not just a bug — these tests are the canary.
 *
 * Invariants:
 *   1. Fireworks: `store` is forced to false even if caller set true.
 *   2. Fireworks: `store: false` is set even if the field was absent.
 *   3. Other providers: body passes through untouched.
 *   4. Pure: the input object is never mutated (defensive immutability).
 *   5. Idempotent: applying twice equals applying once.
 */

import { describe, expect, it } from "vitest";
import { applyProviderGuardrails } from "../provider-guardrails.js";

describe("applyProviderGuardrails", () => {
  describe("fireworks (v1.1-Q8 store=false enforcement)", () => {
    it("forces store=false when caller passed store=true", () => {
      const input = { model: "deepseek-v4", store: true, messages: [] };
      const out = applyProviderGuardrails("fireworks", input);
      expect(out.store).toBe(false);
    });

    it("sets store=false when caller omitted the field", () => {
      const input = { model: "deepseek-v4", messages: [] };
      const out = applyProviderGuardrails("fireworks", input);
      expect(out.store).toBe(false);
    });

    it("preserves store=false when caller already set it correctly", () => {
      const input = { model: "deepseek-v4", store: false, messages: [] };
      const out = applyProviderGuardrails("fireworks", input);
      expect(out.store).toBe(false);
    });

    it("keeps all other body fields unchanged", () => {
      const input = {
        model: "accounts/fireworks/models/deepseek-v4p1",
        store: true,
        messages: [{ role: "user", content: "hello" }],
        temperature: 0.7,
        max_tokens: 1024,
      };
      const out = applyProviderGuardrails("fireworks", input);
      expect(out.model).toBe(input.model);
      expect(out.messages).toEqual(input.messages);
      expect(out.temperature).toBe(0.7);
      expect(out.max_tokens).toBe(1024);
      // The single thing that changed:
      expect(out.store).toBe(false);
    });

    it("is idempotent (apply twice = apply once)", () => {
      const input = { model: "deepseek-v4", store: true, messages: [] };
      const once = applyProviderGuardrails("fireworks", input);
      const twice = applyProviderGuardrails("fireworks", once);
      expect(twice).toEqual(once);
    });

    it("does not mutate the input body (returns a new object)", () => {
      const input = { model: "deepseek-v4", store: true, messages: [] };
      const inputBefore = JSON.parse(JSON.stringify(input));
      applyProviderGuardrails("fireworks", input);
      // Input object is unchanged — `store` is still true.
      expect(input).toEqual(inputBefore);
      expect(input.store).toBe(true);
    });
  });

  describe("non-fireworks providers (passthrough)", () => {
    it("does not touch openai bodies", () => {
      const input = { model: "gpt-4o", store: true, messages: [] };
      const out = applyProviderGuardrails("openai", input);
      // OpenAI's `store` field has different semantics (Logs vs
      // training) and is the caller's choice. Guardrail does not
      // override it.
      expect(out.store).toBe(true);
    });

    it("does not touch anthropic bodies", () => {
      const input = { model: "claude-sonnet-4-6", messages: [], max_tokens: 1024 };
      const out = applyProviderGuardrails("anthropic", input);
      expect(out).toEqual(input);
    });

    it("does not touch gemini bodies", () => {
      const input = { model: "gemini-2.5-pro", contents: [] };
      const out = applyProviderGuardrails("gemini", input);
      expect(out).toEqual(input);
    });

    it("does not touch groq bodies", () => {
      const input = { model: "llama-3.3-70b-versatile", messages: [] };
      const out = applyProviderGuardrails("groq", input);
      expect(out).toEqual(input);
    });

    it("does not touch perplexity bodies", () => {
      const input = { model: "sonar", messages: [] };
      const out = applyProviderGuardrails("perplexity", input);
      expect(out).toEqual(input);
    });

    it("returns a defensive clone for passthrough (caller can mutate safely)", () => {
      const input = { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] };
      const out = applyProviderGuardrails("openai", input);
      // Shallow clone — mutating top-level fields on the output must
      // not bleed into the input.
      (out as { extra?: string }).extra = "added";
      expect((input as { extra?: string }).extra).toBeUndefined();
    });

    it("treats unknown provider names as passthrough", () => {
      // Defensive — if someone adds a new provider to the registry and
      // forgets to add a guardrail clause, the body passes through
      // unchanged rather than throwing. (A new provider that needs a
      // guardrail will trigger a colocated unit-test failure here when
      // the new switch arm lands.)
      const input = { model: "something-new", messages: [] };
      const out = applyProviderGuardrails("unknown-provider", input);
      expect(out).toEqual(input);
    });
  });
});
