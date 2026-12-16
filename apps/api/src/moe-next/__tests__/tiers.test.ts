import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODELS,
  TIERS,
  TIER_NAMES,
  blendedPriceOf,
  checkModelFor,
  fixerFor,
  makerLimitsFor,
  modelFor,
  pickFor,
  resolveTier,
  scaleBudgets,
  turnAllowanceUsd,
  turnBoundaryUsd,
  type TierStep,
} from "../models.js";
import { BUDGETS } from "../agent.js";
import { estimateSlidesUsd } from "../../document-agents/pptx.js";
import { snapshotOf } from "../../moe-content/cache.js";
import { withContentScope } from "../../moe-content/store.js";

const STEPS: TierStep[] = [
  "research",
  "planner",
  "update",
  "voice",
  "check",
  "slides",
  "maker",
  "slides_review",
];

describe("tiers (models.ts)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("resolves the tier in order: the request's, the chat's, MOE_TIER, casual", () => {
    expect(resolveTier({ explicit: "serious", stored: "casual", env: "casual" })).toBe("serious");
    expect(resolveTier({ stored: "serious", env: "casual" })).toBe("serious");
    expect(resolveTier({ env: "serious" })).toBe("serious");
    expect(resolveTier({})).toBe("casual");
    // A value that is not a tier is skipped, not thrown on.
    expect(resolveTier({ explicit: "platinum", stored: null, env: " serious " })).toBe("serious");
    expect(resolveTier({ explicit: 3, stored: "nope", env: "nope" })).toBe("casual");
  });

  // Review of PR #915, finding 6: a stored pick this build does not know used to crash every MODELS[...] read.
  it("a stored model pick that is not in MODELS gives the tier's default", () => {
    const scope = {
      snap: snapshotOf(9, {
        "model:research.casual": { v: "gone-model-1", base: null },
        "model:check.serious": { v: "toString", base: null },
      }),
      drafts: null,
      draftOf: null,
    };
    withContentScope(scope, () => {
      expect(pickFor("casual", "research")).toBe(TIERS.casual.models.research);
      expect(pickFor("serious", "check")).toBe(TIERS.serious.models.check);
      expect(() => checkModelFor("serious", pickFor("serious", "research"))).not.toThrow();
    });
  });

  it("the maker's limits: casual is the old constants, serious is larger on all three", () => {
    const casual = makerLimitsFor("casual");
    const serious = makerLimitsFor("serious");
    expect(casual).toEqual({ capUsd: 0.5, timeMs: 10 * 60_000, maxTokens: 24_000 });
    expect(serious).toEqual({ capUsd: 1.5, timeMs: 20 * 60_000, maxTokens: 32_000 });
    expect(serious.capUsd).toBeGreaterThan(casual.capUsd);
    expect(serious.timeMs).toBeGreaterThan(casual.timeMs);
    expect(serious.maxTokens).toBeGreaterThan(casual.maxTokens);
  });

  it("reads MOE_TIER from the environment when no env is passed", () => {
    vi.stubEnv("MOE_TIER", "serious");
    expect(resolveTier({})).toBe("serious");
    vi.stubEnv("MOE_TIER", "");
    expect(resolveTier({})).toBe("casual");
  });

  it("casual is today's picks and budgets; serious is OpenAI gpt-6 on every step but the checks", () => {
    expect(TIERS.casual.models).toEqual({
      research: "deepseek-v4-pro",
      planner: "glm-5.3-flash",
      update: "glm-5.3-flash",
      voice: "deepseek-v4-flash",
      check: "glm-5.3-flash",
      slides: "deepseek-v4-pro",
      maker: "deepseek-v4-pro",
      slides_review: "glm-5.3-flash",
      // simpleslides step B (16 Nov): the HTML deck's own roles, frontier on every tier; .pptx keeps "slides".
      slides_plan: "gpt-6.1-sol",
      slides_write: "gpt-6.1-sol",
      slides_fix: "gpt-6.1-sol",
      slides_look: "claude-sonnet-5.5",
      slides_edit: "claude-sonnet-5.5",
    });
    expect(TIERS.serious.models).toEqual({
      research: "gpt-6.1-sol",
      planner: "gpt-6.1-sol",
      update: "gpt-6.1-sol",
      voice: "gpt-6-luna",
      check: "deepseek-v4-pro",
      slides: "gpt-6.1-sol",
      maker: "gpt-6.1-sol",
      // The design check reads images: the same vision model on both tiers.
      slides_review: "glm-5.3-flash",
      slides_plan: "gpt-6.1-sol",
      slides_write: "gpt-6.1-sol",
      slides_fix: "gpt-6.1-sol",
      slides_look: "claude-sonnet-5.5",
      slides_edit: "claude-sonnet-5.5",
    });
    expect(TIERS.casual.capUsd).toBe(1);
    expect(TIERS.serious.capUsd).toBe(4);
    expect(BUDGETS).toBe(TIERS.casual.budgets);
    expect(TIERS.casual.budgets.deep).toEqual({ rounds: 16, searches: 18, reads: 14, minutes: 8 });
  });

  it("looks up every step's model per tier", () => {
    for (const tier of TIER_NAMES)
      for (const step of STEPS) {
        const key = modelFor(tier, step);
        expect(key, `${tier}.${step}`).toBe(TIERS[tier].models[step]);
        expect(MODELS[key], `${tier}.${step}`).toBeDefined();
      }
  });

  // A4: the Bench is the only owner of Moe's research model: its published pick, else code's default.
  it("takes the research model from the Bench's pick per tier, else code's default", () => {
    const scope = {
      snap: snapshotOf(9, { "model:research.serious": { v: "kimi-k3", base: null } }),
      drafts: null,
      draftOf: null,
    };
    withContentScope(scope, () => {
      expect(modelFor("serious", "research")).toBe("kimi-k3");
      expect(modelFor("casual", "research")).toBe(TIERS.casual.models.research);
    });
  });

  it("lets MOE_MODEL override the research step on every tier, and only that step", () => {
    vi.stubEnv("MOE_MODEL", "kimi-k3");
    for (const tier of TIER_NAMES) {
      expect(modelFor(tier, "research")).toBe("kimi-k3");
      expect(modelFor(tier, "planner")).toBe(TIERS[tier].models.planner);
    }
    vi.stubEnv("MOE_MODEL", "not-a-model");
    expect(modelFor("serious", "research")).toBe("gpt-6.1-sol");
  });

  it("scales serious budgets to 1.5 x casual on every limit, rounded", () => {
    for (const depth of Object.keys(TIERS.casual.budgets) as (keyof typeof BUDGETS)[]) {
      const c = TIERS.casual.budgets[depth];
      expect(TIERS.serious.budgets[depth]).toEqual({
        rounds: Math.round(c.rounds * 1.5),
        searches: Math.round(c.searches * 1.5),
        reads: Math.round(c.reads * 1.5),
        minutes: Math.round(c.minutes * 1.5),
      });
    }
    expect(TIERS.serious.budgets.deep).toEqual({
      rounds: 24,
      searches: 27,
      reads: 21,
      minutes: 12,
    });
    expect(scaleBudgets(TIERS.casual.budgets, 1)).toEqual(TIERS.casual.budgets);
  });

  it("checks claims with a model from another lab than the research model, on every tier", () => {
    for (const tier of TIER_NAMES) {
      const { research, check } = TIERS[tier].models;
      expect(MODELS[check].lab, tier).not.toBe(MODELS[research].lab);
      expect(checkModelFor(tier, research)).toBe(check);
      // The fixer is never from the checker's lab either.
      expect(MODELS[fixerFor(research, check)].lab, tier).not.toBe(MODELS[check].lab);
    }
  });

  it("falls back to a helper from another lab when a research override shares the checker's lab", () => {
    // Casual's checker is GLM; research overridden to a GLM model must not be checked by GLM.
    const checker = checkModelFor("casual", "glm-5.3");
    expect(MODELS[checker].lab).not.toBe("zhipu");
    // Serious's checker is DeepSeek; research overridden to DeepSeek must not be checked by DeepSeek.
    expect(MODELS[checkModelFor("serious", "deepseek-v4-pro")].lab).not.toBe("deepseek");
  });

  it("states the per-turn allowance and the failsafe boundary: cap / 8 and cap / 12, doubled", () => {
    expect(turnAllowanceUsd("casual")).toBeCloseTo(0.125, 10);
    expect(turnAllowanceUsd("serious")).toBeCloseTo(4 / 12, 10);
    expect(turnBoundaryUsd("casual")).toBeCloseTo(0.25, 10);
    expect(turnBoundaryUsd("serious")).toBeCloseTo(8 / 12, 10);
  });

  it("prices a slide set for the tier's slides model: casual unchanged, serious by the price ratio", () => {
    expect(estimateSlidesUsd(15)).toBeCloseTo(0.28, 9);
    expect(estimateSlidesUsd(15, "casual")).toBe(estimateSlidesUsd(15));
    const ratio = blendedPriceOf("gpt-6.1-sol") / blendedPriceOf("deepseek-v4-pro");
    expect(ratio).toBeCloseTo(12 / 5.28, 9);
    expect(estimateSlidesUsd(15, "serious")).toBeCloseTo(0.28 * ratio, 9);
    expect(estimateSlidesUsd(40, "serious")).toBeGreaterThan(estimateSlidesUsd(40, "casual"));
  });
});
