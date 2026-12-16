// The fast-inference models of the latency bake-off (9 Dec 2026): Claude Haiku 5.5 and GLM-5.3 on OpenRouter's fastest
// provider, gpt-oss-120b on Groq. The Bench can give them to a step; nothing picks them until it does. The hosts are
// fakes: no call leaves the test.
import "../../moe-content/all-sites.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHostTimeouts, callHosts, chat, chatJSON, type ToolSpec } from "../llm.js";
import {
  MODELS,
  TIERS,
  TIER_NAMES,
  blendedPriceOf,
  checkerFor,
  costUsd,
  primaryPriceOf,
  type ModelKey,
  type TierStep,
} from "../models.js";
import { failed, modelChoices, runContract } from "../../moe-content/contract.js";
import { loopUsd, type SectionResponse } from "../../free-form/section.js";

const HAIKU = "claude-haiku-5.5" as const;
const OSS = "gpt-oss-120b" as const;
const GLM = "glm-5.3-fastest" as const;
const FAST: ModelKey[] = [HAIKU, OSS, GLM];
/** The steps the bake-off gives them: the HTML deck's planner, writer and fixer, and the research rounds. */
const BAKE_OFF: TierStep[] = ["slides_plan", "slides_write", "slides_fix", "research"];
/** The steps that send the model pictures of the drawn pages (contract.ts model_vision). */
const EYES: TierStep[] = ["slides_review", "slides_look"];
const KEYS = [
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "OPENAI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
];
const ROUTED = { data_collection: "deny", allow_fallbacks: true, sort: "throughput" };

/** Only these hosts have a key. */
function keysFor(...hosts: ("groq" | "openrouter")[]): void {
  for (const k of KEYS) vi.stubEnv(k, "");
  if (hosts.includes("groq")) vi.stubEnv("GROQ_API_KEY", "gq");
  if (hosts.includes("openrouter")) vi.stubEnv("OPENROUTER_API_KEY", "or");
}

const failures = (r: ReturnType<typeof runContract>) =>
  r.filter((x) => !x.ok && !x.warn).map((x) => ({ id: x.id, why: x.why }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the fast models in the registry", () => {
  it("Claude Haiku 5.5: OpenRouter only, routed by throughput, at its listing's prices; it reads images", () => {
    const m = MODELS[HAIKU];
    expect(m).toEqual({
      label: "Claude Haiku 5.5",
      lab: "anthropic",
      temperature: 1.0,
      vision: true,
      hosts: {
        openrouter: {
          id: "anthropic/claude-haiku-5.5",
          price: { in: 0.1, cached: 0.01, out: 0.5 },
          body: { provider: { sort: "throughput" } },
        },
      },
    });
    expect(callHosts(HAIKU)).toEqual(["openrouter"]);
  });

  it("gpt-oss-120b: Groq first, OpenRouter's fastest provider behind it; text only", () => {
    const m = MODELS[OSS];
    expect(m).toEqual({
      label: "gpt-oss-120b",
      lab: "openai",
      temperature: 1.0,
      hosts: {
        groq: { id: "openai/gpt-oss-120b", price: { in: 0.33, cached: 0.17, out: 0.71 } },
        openrouter: {
          id: "openai/gpt-oss-120b",
          price: { in: 0.35, cached: 0.35, out: 0.95 },
          body: { provider: { sort: "throughput" } },
        },
      },
    });
    expect(callHosts(OSS)).toEqual(["groq", "openrouter"]);
  });

  it("GLM-5.3 (fastest host): OpenRouter only, priced at its dearest (priority) endpoint; text only", () => {
    const m = MODELS[GLM];
    expect(m).toEqual({
      label: "GLM-5.3 (fastest host)",
      lab: "zhipu",
      temperature: 0.6,
      hosts: {
        openrouter: {
          id: "z-ai/glm-5.3",
          price: { in: 2.1, cached: 0.39, out: 6.6 },
          body: { provider: { sort: "throughput" } },
        },
      },
    });
    // The same model as "glm-5.3", whose own route (Fireworks first) is unchanged.
    expect(m.hosts.openrouter.id).toBe(MODELS["glm-5.3"].hosts.openrouter.id);
    expect(callHosts("glm-5.3")).toEqual(["fireworks", "together", "openrouter"]);
  });

  it("none has a backup effort: no primary host documents the effort it runs at by default", () => {
    for (const k of FAST) expect(MODELS[k]).not.toHaveProperty("backupEffort");
  });

  it("is no tier's default for any step", () => {
    for (const t of TIER_NAMES)
      for (const pick of Object.values(TIERS[t].models)) expect(FAST).not.toContain(pick);
  });

  it("are listed after every older model, so a lookup by host id finds the older entry first", () => {
    // Only round 2's models (models-round2.test.ts) come after them.
    const keys = Object.keys(MODELS);
    const at = keys.indexOf(HAIKU);
    expect(keys.slice(at, at + 3)).toEqual(FAST);
    expect(keys.slice(at + 3)).toEqual(["kimi-k3.1-pro", "gpt-6.1-sol-fast"]);
    // The free-form loop prices a call by the first entry with its id: z-ai/glm-5.3 stays at "glm-5.3"'s price.
    const res = {
      model: "openrouter:z-ai/glm-5.3",
      tokens_in: 1_000_000,
      tokens_out: 1_000_000,
      search_usd: 0,
    } as SectionResponse;
    const own = MODELS["glm-5.3"].hosts.openrouter.price;
    expect(loopUsd(res)).toBeCloseTo(own.in + own.out, 9);
  });

  it("the citation checker of each comes from another lab", () => {
    for (const k of FAST) expect(MODELS[checkerFor(k)].lab).not.toBe(MODELS[k].lab);
  });
});

describe("the Bench takes each pick for the steps it can do, and refuses the rest with a reason", () => {
  beforeEach(() => keysFor("groq", "openrouter"));

  it("all three can be picked for the deck's plan, write and fix steps and for research, on both tiers", () => {
    for (const t of TIER_NAMES)
      for (const s of BAKE_OFF) {
        const key = `model:${s}.${t}`;
        for (const m of FAST) {
          const r = runContract(key, m, { def: "x" });
          expect(failed(r), `${key} ${m}`).toBe(false);
          expect(failures(r), `${key} ${m}`).toEqual([]);
        }
        expect(modelChoices(key)).toEqual(expect.arrayContaining(FAST));
      }
  });

  it("the design check's steps refuse the two that read no images, saying why; Haiku reads them", () => {
    for (const t of TIER_NAMES)
      for (const s of EYES) {
        const key = `model:${s}.${t}`;
        for (const m of [OSS, GLM])
          expect(failures(runContract(key, m, { def: "x" })), `${key} ${m}`).toEqual([
            { id: "model_vision", why: "The design check needs a model that reads images" },
          ]);
        expect(failed(runContract(key, HAIKU, { def: "x" })), key).toBe(false);
        const offered = modelChoices(key);
        expect(offered).toContain(HAIKU);
        expect(offered).not.toContain(OSS);
        expect(offered).not.toContain(GLM);
      }
  });

  it("a model with no host keyed here is refused, saying so; gpt-oss-120b needs only one of its two", () => {
    const noHost = { id: "model_host", why: "No host for it has a key in this environment" };
    keysFor();
    for (const m of FAST)
      expect(failures(runContract("model:slides_write.casual", m, { def: "x" }))).toEqual([noHost]);
    keysFor("groq");
    expect(failed(runContract("model:slides_write.casual", OSS, { def: "x" }))).toBe(false);
    expect(failures(runContract("model:slides_write.casual", HAIKU, { def: "x" }))).toEqual([
      noHost,
    ]);
    expect(modelChoices("model:slides_write.casual")).toContain(OSS);
    expect(modelChoices("model:slides_write.casual")).not.toContain(GLM);
  });
});

type Sent = { url: string; body: Record<string, unknown> };
/** A whole JSON reply; hosts the test names refuse with a 404 (the model is not there). */
function fakeHosts(usage: Record<string, unknown>, refuse: string[] = []): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      if (refuse.some((h) => url.includes(h)))
        return new Response("Model not found, inaccessible, and/or not deployed", { status: 404 });
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
          usage,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    })
  );
  return sent;
}
const USAGE = { prompt_tokens: 10_000, completion_tokens: 2_000 };
const ASK = [{ role: "user" as const, content: "Write slide 3 as JSON." }];
const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "search",
      description: "the web",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
  },
];

describe("the request each one sends", () => {
  beforeEach(() => {
    __resetHostTimeouts();
    keysFor("groq", "openrouter");
  });

  it("Haiku, as a slide step asks (JSON, an effort): OpenRouter's fastest provider, the data policy kept", async () => {
    const sent = fakeHosts(USAGE);
    await chatJSON({ model: HAIKU, messages: ASK, maxTokens: 9_600, effort: "medium" });
    expect(sent).toHaveLength(1);
    const { url, body } = sent[0]!;
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(body.model).toBe("anthropic/claude-haiku-5.5");
    expect(body.provider).toEqual(ROUTED);
    expect(body.reasoning).toEqual({ effort: "medium" });
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBe(9_600);
    expect(body.stream).toBe(true);
  });

  it("gpt-oss-120b on Groq: the effort as Groq's field, JSON mode, its temperature, no OpenRouter routing", async () => {
    const sent = fakeHosts(USAGE);
    const r = await chatJSON({ model: OSS, messages: ASK, maxTokens: 32_000, effort: "low" });
    expect(r.calls[0]!.host).toBe("groq");
    const { url, body } = sent[0]!;
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(body.model).toBe("openai/gpt-oss-120b");
    expect(body.reasoning_effort).toBe("low");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.temperature).toBe(1);
    expect(body.max_tokens).toBe(32_000);
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty("provider");
    expect(body).not.toHaveProperty("reasoning");
  });

  it("gpt-oss-120b as a research round (tools, no effort); when Groq fails, OpenRouter gets the same, routed", async () => {
    const sent = fakeHosts(USAGE, ["groq.com"]);
    const r = await chat({
      model: OSS,
      messages: ASK,
      tools: TOOLS,
      toolChoice: "auto",
      maxTokens: 16_000,
    });
    expect(r.host).toBe("openrouter");
    expect(sent.map((s) => new URL(s.url).hostname)).toEqual(["api.groq.com", "openrouter.ai"]);
    const [groq, or] = sent.map((s) => s.body);
    for (const b of [groq!, or!]) {
      expect(b.tools).toEqual(TOOLS);
      expect(b.tool_choice).toBe("auto");
      expect(b).not.toHaveProperty("reasoning_effort");
      // No backup effort: OpenRouter's provider runs its own default, as Groq does.
      expect(b).not.toHaveProperty("reasoning");
    }
    expect(or!.model).toBe("openai/gpt-oss-120b");
    expect(or!.provider).toEqual(ROUTED);
  });

  it("GLM-5.3 (fastest host): OpenRouter's fastest provider, at GLM's temperature", async () => {
    const sent = fakeHosts(USAGE);
    await chatJSON({ model: GLM, messages: ASK, effort: "high" });
    const { url, body } = sent[0]!;
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(body.model).toBe("z-ai/glm-5.3");
    expect(body.provider).toEqual(ROUTED);
    expect(body.temperature).toBe(0.6);
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("a caller's OpenRouter fields still win: field by field in `provider`, whole elsewhere", async () => {
    const sent = fakeHosts(USAGE);
    await chat({
      model: GLM,
      messages: ASK,
      effort: "low",
      hostBody: {
        openrouter: { reasoning: { enabled: false }, provider: { order: ["z-ai"], sort: "price" } },
      },
    });
    const body = sent[0]!.body;
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.provider).toEqual({
      data_collection: "deny",
      allow_fallbacks: true,
      sort: "price",
      order: ["z-ai"],
    });
  });

  it("a model with no routing of its own sends OpenRouter the data policy alone, as before", async () => {
    const sent = fakeHosts(USAGE);
    await chat({ model: "claude-sonnet-5.5", messages: ASK });
    expect(sent[0]!.body.provider).toEqual({ data_collection: "deny", allow_fallbacks: true });
  });
});

describe("the meter prices them", () => {
  beforeEach(() => {
    __resetHostTimeouts();
    keysFor("groq", "openrouter");
  });

  it("a Groq call (Groq reports no cost) at the registry price", async () => {
    fakeHosts({ ...USAGE, prompt_tokens_details: { cached_tokens: 4_000 } });
    const r = await chat({ model: OSS, messages: ASK });
    expect(r.host).toBe("groq");
    // 6,000 * 0.33 + 4,000 * 0.17 + 2,000 * 0.71 per million
    expect(r.usd).toBeCloseTo((6_000 * 0.33 + 4_000 * 0.17 + 2_000 * 0.71) / 1e6, 12);
  });

  it("an OpenRouter call at what OpenRouter reports, else at the registry price", async () => {
    for (const m of [HAIKU, GLM]) {
      fakeHosts({ ...USAGE, cost: 0.0123 });
      expect((await chat({ model: m, messages: ASK })).usd, m).toBe(0.0123);
      fakeHosts(USAGE);
      const price = MODELS[m].hosts.openrouter.price;
      expect((await chat({ model: m, messages: ASK })).usd, m).toBeCloseTo(
        costUsd(price, 10_000, 0, 2_000),
        12
      );
    }
  });

  it("estimates read the primary host's price", () => {
    expect(primaryPriceOf(HAIKU)).toEqual({ in: 0.1, cached: 0.01, out: 0.5 });
    expect(primaryPriceOf(OSS)).toEqual({ in: 0.33, cached: 0.17, out: 0.71 });
    expect(primaryPriceOf(GLM)).toEqual({ in: 2.1, cached: 0.39, out: 6.6 });
    expect(blendedPriceOf(HAIKU)).toBeCloseTo(0.6, 9);
    expect(blendedPriceOf(OSS)).toBeCloseTo(1.04, 9);
    expect(blendedPriceOf(GLM)).toBeCloseTo(8.7, 9);
  });
});
