// Claude Sonnet 5.5 is a model Moe can be given (OpenRouter only), and nothing picks it until the Bench does.
import "../../moe-content/all-sites.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, callHosts } from "../llm.js";
import {
  MODELS,
  TIERS,
  TIER_NAMES,
  blendedPriceOf,
  checkModelFor,
  costUsd,
  modelFor,
  type TierStep,
} from "../models.js";
import { typicalCostUsd } from "../../file-maker/loop.js";
import { estimateSlidesUsd } from "../../document-agents/pptx.js";
import { failed, runContract } from "../../moe-content/contract.js";
import { snapshotOf } from "../../moe-content/cache.js";
import { withContentScope } from "../../moe-content/store.js";

const SONNET = "claude-sonnet-5.5" as const;
const STEPS: TierStep[] = Object.keys(TIERS.casual.models) as TierStep[];
const ids = (r: ReturnType<typeof runContract>) => r.filter((x) => !x.ok).map((x) => x.id);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Claude Sonnet 5.5 in the registry", () => {
  it("is on OpenRouter only, at the id and prices its listing gave on 2026-11-04", () => {
    const m = MODELS[SONNET];
    expect(m.label).toBe("Claude Sonnet 5.5");
    expect(m.lab).toBe("anthropic");
    expect(m.vision).toBe(true);
    expect(Object.keys(m.hosts)).toEqual(["openrouter"]);
    expect(m.hosts.openrouter).toEqual({
      id: "anthropic/claude-sonnet-5.5",
      price: { in: 2.0, cached: 0.1, out: 10.0 },
    });
    expect(callHosts(SONNET)).toEqual(["openrouter"]);
  });

  it("is no tier's default but the HTML deck's eyes (simpleslides step D): every other step keeps the pick it had", () => {
    for (const t of TIER_NAMES)
      for (const s of STEPS)
        if (s === "slides_look" || s === "slides_edit") expect(TIERS[t].models[s]).toBe(SONNET);
        else expect(TIERS[t].models[s]).not.toBe(SONNET);
  });
});

describe("cost accounting reads the registry price", () => {
  it("costUsd bills uncached, cached and output tokens at 2 / 0.1 / 10 per million", () => {
    const price = MODELS[SONNET].hosts.openrouter.price;
    // 800k uncached in + 200k cached + 100k out = 1.60 + 0.02 + 1.00
    expect(costUsd(price, 1_000_000, 200_000, 100_000)).toBeCloseTo(2.62, 9);
  });

  it("a call that OpenRouter does not price is metered at the registry price; one it prices, at its figure", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "or");
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    let reply: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "hello" } }],
            ...reply,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );
    reply = {
      usage: {
        prompt_tokens: 10_000,
        completion_tokens: 2_000,
        prompt_tokens_details: { cached_tokens: 4_000 },
      },
    };
    const own = await chat({ model: SONNET, messages: [{ role: "user", content: "hi" }] });
    expect(sent[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0]!.body.model).toBe("anthropic/claude-sonnet-5.5");
    expect(own.host).toBe("openrouter");
    // 6,000 * 2 + 4,000 * 0.1 + 2,000 * 10 = 12,000 + 400 + 20,000 per million
    expect(own.usd).toBeCloseTo(0.0324, 9);

    reply = {
      usage: { prompt_tokens: 10_000, completion_tokens: 2_000, cost: 0.05 },
    };
    expect((await chat({ model: SONNET, messages: [{ role: "user", content: "hi" }] })).usd).toBe(
      0.05
    );
  });

  it("the quotes and caps that price a step from its model follow the pick", () => {
    // The Excel maker's typical file: 2.5 rounds of 30,000 in and 8,000 out.
    expect(typicalCostUsd(SONNET)).toBeCloseTo(2.5 * ((30_000 * 2 + 8_000 * 10) / 1e6), 4);
    expect(blendedPriceOf(SONNET)).toBe(12);
    // A slide set picked onto it is estimated by the price ratio, as GPT-6.1 Sol's is (same price).
    const scope = {
      snap: snapshotOf(3, { "model:slides.casual": { v: SONNET, base: null } }),
      drafts: null,
      draftOf: null,
    };
    withContentScope(scope, () => {
      expect(modelFor("casual", "slides")).toBe(SONNET);
      expect(estimateSlidesUsd(15, "casual")).toBeCloseTo(0.28 * (12 / 5.28), 9);
    });
    expect(estimateSlidesUsd(15, "casual")).toBeCloseTo(0.28, 9);
  });
});

describe("the Bench contract takes the pick", () => {
  const keys = TIER_NAMES.flatMap((t) => STEPS.map((s) => `model:${s}.${t}`));

  it("accepts it for every step key that exists, on both tiers, when OpenRouter has a key", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    // 16 Nov: simpleslides step B added slides_plan, slides_write and slides_fix.
    // simpleslides step D added slides_look; the editor (17 Nov) slides_edit.
    expect(keys).toHaveLength(26);
    for (const key of keys) {
      const r = runContract(key, SONNET, { def: "x" });
      expect(failed(r), key).toBe(false);
      expect(ids(r), key).toEqual([]);
    }
  });

  it("includes the design check: it reads images", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    for (const tier of TIER_NAMES)
      expect(failed(runContract(`model:slides_review.${tier}`, SONNET, { def: "x" }))).toBe(false);
  });

  it("refuses it where OpenRouter has no key, naming the host", () => {
    for (const k of [
      "FIREWORKS_API_KEY",
      "TOGETHER_API_KEY",
      "OPENAI_API_KEY",
      "GROQ_API_KEY",
      "OPENROUTER_API_KEY",
    ])
      vi.stubEnv(k, k === "OPENROUTER_API_KEY" ? "" : "test");
    expect(ids(runContract("model:research.casual", SONNET, { def: "x" }))).toEqual(["model_host"]);
  });

  it("warns, never blocks, when it is the checker and the research model is also Claude", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    const r = runContract("model:check.casual", SONNET, { def: "x", resolve: () => SONNET });
    expect(failed(r)).toBe(false);
    expect(r.find((x) => x.id === "check_lab")?.warn).toBe(true);
    // Against the casual default (DeepSeek) it is another lab: no warning.
    const clean = runContract("model:check.casual", SONNET, { def: "x" });
    expect(clean.find((x) => x.id === "check_lab")).toBeUndefined();
  });
});

describe("a pick takes effect, and the checker stays another lab", () => {
  it("modelFor returns the Bench's pick for research, planner, update, voice, check, slides and maker", () => {
    const picks = Object.fromEntries(
      STEPS.map((s) => [`model:${s}.casual`, { v: SONNET, base: null }])
    );
    withContentScope({ snap: snapshotOf(4, picks), drafts: null, draftOf: null }, () => {
      for (const s of STEPS) expect(modelFor("casual", s), s).toBe(SONNET);
      // The citation checker is never the author's lab: Claude writing, a helper from another lab checks.
      expect(MODELS[checkModelFor("casual", SONNET)].lab).not.toBe("anthropic");
    });
    // Nothing leaks outside the scope.
    expect(modelFor("casual", "research")).toBe(TIERS.casual.models.research);
  });
});
