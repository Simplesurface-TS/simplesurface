// Round 2 of the latency bake-off (9 Dec 2026): Kimi K3.1 Pro on OpenRouter's fastest provider, and GPT-6.1 Sol on
// OpenAI's Fast mode (`service_tier: "fast"`), metered at the tier that served the call. The Bench can give either to a
// step; nothing picks them until it does. The hosts are fakes: no call leaves the test.
import "../../moe-content/all-sites.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHostTimeouts, callHosts, chat, chatJSON, type ToolSpec } from "../llm.js";
import {
  MODELS,
  OPENAI_TIER_PRICES,
  TIERS,
  TIER_NAMES,
  checkerFor,
  costUsd,
  primaryPriceOf,
  servedPrice,
  serviceTierOf,
  type ModelKey,
  type TierStep,
} from "../models.js";
import { failed, modelChoices, runContract } from "../../moe-content/contract.js";
import { loopUsd, type SectionResponse } from "../../free-form/section.js";
import { setOpsLogSink } from "../../lib/ops-log.js";

const KIMI = "kimi-k3.1-pro" as const;
const FAST = "gpt-6.1-sol-fast" as const;
const ROUND2: ModelKey[] = [KIMI, FAST];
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
const STANDARD = { in: 2, cached: 0.1, out: 10 };
const FAST_RATE = { in: 4, cached: 0.2, out: 20 };

/** Only these hosts have a key. */
function keysFor(...hosts: ("openai" | "openrouter")[]): void {
  for (const k of KEYS) vi.stubEnv(k, "");
  if (hosts.includes("openai")) vi.stubEnv("OPENAI_API_KEY", "oa");
  if (hosts.includes("openrouter")) vi.stubEnv("OPENROUTER_API_KEY", "or");
}

const failures = (r: ReturnType<typeof runContract>) =>
  r.filter((x) => !x.ok && !x.warn).map((x) => ({ id: x.id, why: x.why }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the round-2 models in the registry", () => {
  it("Kimi K3.1 Pro: OpenRouter only, routed by throughput, at its dearest endpoint's prices; it reads images", () => {
    expect(MODELS[KIMI]).toEqual({
      label: "Kimi K3.1 Pro",
      lab: "moonshot",
      temperature: 1.0,
      vision: true,
      backupEffort: "high",
      hosts: {
        openrouter: {
          id: "moonshotai/kimi-k3.1-pro",
          price: { in: 4.6, cached: 0.32, out: 23 },
          body: { provider: { sort: "throughput" } },
        },
      },
    });
    expect(callHosts(KIMI)).toEqual(["openrouter"]);
    // Not the older Kimi K3, whose route is unchanged.
    expect(MODELS["kimi-k3"].hosts.openrouter.id).toBe("moonshotai/kimi-k3");
    expect(callHosts("kimi-k3")).toEqual(["fireworks", "together", "openrouter"]);
  });

  it("GPT-6.1 Sol (Fast): the same OpenAI model, asked for on the Fast tier, at the Fast rate", () => {
    expect(MODELS[FAST]).toEqual({
      label: "GPT-6.1 Sol (Fast)",
      lab: "openai",
      temperature: 1.0,
      vision: true,
      hosts: {
        openai: { id: "gpt-6.1-sol", price: FAST_RATE, body: { service_tier: "fast" } },
      },
    });
    expect(callHosts(FAST)).toEqual(["openai"]);
    // The Standard entry is unchanged: no tier asked, at the Standard rate.
    expect(MODELS["gpt-6.1-sol"].hosts).toEqual({
      openai: { id: "gpt-6.1-sol", price: STANDARD },
    });
  });

  it("the tier price table agrees with the registry: Standard is gpt-6.1-sol's price, Fast is twice it", () => {
    const t = OPENAI_TIER_PRICES["gpt-6.1-sol"];
    expect(t.default).toEqual(MODELS["gpt-6.1-sol"].hosts.openai.price);
    expect(t.fast).toEqual(MODELS[FAST].hosts.openai.price);
    expect(t.fast).toEqual({
      in: 2 * t.default.in,
      cached: 2 * t.default.cached,
      out: 2 * t.default.out,
    });
  });

  it("Kimi's backup effort is high, so a call naming none does not run at its default, max; Sol (Fast) has none", () => {
    expect(MODELS[KIMI].backupEffort).toBe("high");
    expect(MODELS[FAST]).not.toHaveProperty("backupEffort");
  });

  it("is no tier's default for any step", () => {
    for (const t of TIER_NAMES)
      for (const pick of Object.values(TIERS[t].models)) expect(ROUND2).not.toContain(pick);
  });

  it("are listed last, so a lookup by host id finds gpt-6.1-sol's Standard entry first", () => {
    expect(Object.keys(MODELS).slice(-2)).toEqual(ROUND2);
    const res = {
      model: "openai:gpt-6.1-sol",
      tokens_in: 1_000_000,
      tokens_out: 1_000_000,
      search_usd: 0,
    } as SectionResponse;
    expect(loopUsd(res)).toBeCloseTo(STANDARD.in + STANDARD.out, 9);
  });

  it("the citation checker of each comes from another lab", () => {
    for (const k of ROUND2) expect(MODELS[checkerFor(k)].lab).not.toBe(MODELS[k].lab);
  });

  it("Mercury 3 is not in the registry: OpenRouter serves it on no endpoint (9 Dec)", () => {
    expect(Object.keys(MODELS).some((k) => /mercury/i.test(k))).toBe(false);
  });
});

describe("the Bench takes each pick for the steps it can do, and refuses the rest with a reason", () => {
  beforeEach(() => keysFor("openai", "openrouter"));

  it("both can be picked for the deck's plan, write and fix steps and for research, on both tiers", () => {
    for (const t of TIER_NAMES)
      for (const s of BAKE_OFF) {
        const key = `model:${s}.${t}`;
        for (const m of ROUND2) {
          const r = runContract(key, m, { def: "x" });
          expect(failures(r), `${key} ${m}`).toEqual([]);
          expect(failed(r), `${key} ${m}`).toBe(false);
        }
        expect(modelChoices(key)).toEqual(expect.arrayContaining(ROUND2));
      }
  });

  it("both read images, so the design check's steps take them too", () => {
    for (const t of TIER_NAMES)
      for (const s of EYES) {
        const key = `model:${s}.${t}`;
        for (const m of ROUND2)
          expect(failed(runContract(key, m, { def: "x" })), `${key} ${m}`).toBe(false);
        expect(modelChoices(key)).toEqual(expect.arrayContaining(ROUND2));
      }
  });

  it("a pick whose host has no key here is refused, saying so; each needs only its own host's key", () => {
    const noHost = { id: "model_host", why: "No host for it has a key in this environment" };
    const key = "model:slides_write.casual";
    keysFor();
    for (const m of ROUND2)
      expect(failures(runContract(key, m, { def: "x" })), m).toEqual([noHost]);
    keysFor("openai");
    expect(failed(runContract(key, FAST, { def: "x" }))).toBe(false);
    expect(failures(runContract(key, KIMI, { def: "x" }))).toEqual([noHost]);
    expect(modelChoices(key)).toContain(FAST);
    expect(modelChoices(key)).not.toContain(KIMI);
    keysFor("openrouter");
    expect(failed(runContract(key, KIMI, { def: "x" }))).toBe(false);
    expect(failures(runContract(key, FAST, { def: "x" }))).toEqual([noHost]);
  });

  it("a Mercury 3 pick is refused: not a model in the registry", () => {
    for (const s of BAKE_OFF)
      expect(failures(runContract(`model:${s}.casual`, "mercury-3", { def: "x" }))).toEqual([
        { id: "model_known", why: "Not a model in the registry" },
      ]);
  });
});

type Sent = { url: string; body: Record<string, unknown> };
/** One scripted JSON reply for every call; each request is recorded. */
function fakeHosts(reply: Record<string, unknown>): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Response(JSON.stringify(reply), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  return sent;
}
const USAGE = { prompt_tokens: 10_000, completion_tokens: 2_000 };
/** A chat-completions reply; `tier` is the service tier the reply reports (absent when undefined). */
const chatReply = (usage: Record<string, unknown> = USAGE, tier?: string) => ({
  choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
  usage,
  ...(tier !== undefined ? { service_tier: tier } : {}),
});
/** A Responses API reply (a call with tools). */
const responsesReply = (tier?: string) => ({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }],
  usage: {
    input_tokens: 10_000,
    output_tokens: 2_000,
    input_tokens_details: { cached_tokens: 4_000 },
  },
  ...(tier !== undefined ? { service_tier: tier } : {}),
});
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
    keysFor("openai", "openrouter");
  });

  it("Kimi K3.1 Pro, as a slide step asks (JSON, an effort): OpenRouter's fastest provider, the data policy kept", async () => {
    const sent = fakeHosts(chatReply());
    await chatJSON({ model: KIMI, messages: ASK, maxTokens: 9_600, effort: "medium" });
    expect(sent).toHaveLength(1);
    const { url, body } = sent[0]!;
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(body.model).toBe("moonshotai/kimi-k3.1-pro");
    expect(body.provider).toEqual(ROUTED);
    // The effort goes as asked; OpenRouter maps it onto the model's own levels (low, high, max).
    expect(body.reasoning).toEqual({ effort: "medium" });
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.temperature).toBe(1);
    expect(body.max_tokens).toBe(9_600);
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty("service_tier");
  });

  it("Kimi K3.1 Pro as a research round (tools, no effort): sent its backup effort, high, not left at max", async () => {
    const sent = fakeHosts(chatReply());
    await chat({ model: KIMI, messages: ASK, tools: TOOLS, toolChoice: "auto", maxTokens: 16_000 });
    const { body } = sent[0]!;
    expect(body.tools).toEqual(TOOLS);
    expect(body.tool_choice).toBe("auto");
    expect(body.provider).toEqual(ROUTED);
    expect(body.reasoning).toEqual({ effort: "high" });
    expect(body).not.toHaveProperty("reasoning_effort");
  });

  it("Kimi K3.1 Pro under THINK_LESS (a research round that spent its allowance thinking): thinking still off", async () => {
    const sent = fakeHosts(chatReply());
    // run.ts THINK_LESS: an effort of low, and OpenRouter's reasoning turned off in the caller's hostBody, which wins.
    await chat({
      model: KIMI,
      messages: ASK,
      tools: TOOLS,
      effort: "low",
      hostBody: { openrouter: { reasoning: { enabled: false } } },
    });
    const { body } = sent[0]!;
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.provider).toEqual(ROUTED);
  });

  it("Kimi K3.1 Pro: a caller's OpenRouter reasoning wins over its backup effort too, with no effort named", async () => {
    const sent = fakeHosts(chatReply());
    await chat({
      model: KIMI,
      messages: ASK,
      hostBody: { openrouter: { reasoning: { enabled: false } } },
    });
    expect(sent[0]!.body.reasoning).toEqual({ enabled: false });
  });

  it("Sol (Fast) without tools: chat completions with service_tier fast, and nothing else changed", async () => {
    const sent = fakeHosts(chatReply(USAGE, "fast"));
    await chatJSON({ model: FAST, messages: ASK, maxTokens: 9_600, effort: "medium" });
    const fast = sent[0]!;
    const plainSent = fakeHosts(chatReply(USAGE, "default"));
    await chatJSON({ model: "gpt-6.1-sol", messages: ASK, maxTokens: 9_600, effort: "medium" });
    const plain = plainSent[0]!;
    expect(fast.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(fast.body.service_tier).toBe("fast");
    expect(fast.body.model).toBe("gpt-6.1-sol");
    expect(fast.body).not.toHaveProperty("temperature");
    // The same request as Standard Sol's, with the tier added.
    const { service_tier: _tier, ...rest } = fast.body;
    expect(rest).toEqual(plain.body);
    expect(plain.body).not.toHaveProperty("service_tier");
  });

  it("Sol (Fast) with tools: the Responses API, with service_tier fast", async () => {
    const sent = fakeHosts(responsesReply("fast"));
    const r = await chat({ model: FAST, messages: ASK, tools: TOOLS, effort: "high" });
    expect(r.message.content).toBe("done");
    const { url, body } = sent[0]!;
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(body.service_tier).toBe("fast");
    expect(body.model).toBe("gpt-6.1-sol");
    expect(body.reasoning).toEqual({ effort: "high" });
    expect(body.store).toBe(false);
  });

  it("a caller's hostBody still wins over the model's tier", async () => {
    const sent = fakeHosts(chatReply(USAGE, "default"));
    await chat({ model: FAST, messages: ASK, hostBody: { openai: { service_tier: "default" } } });
    expect(sent[0]!.body.service_tier).toBe("default");
  });
});

describe("the meter prices them", () => {
  let lines: Record<string, unknown>[] = [];
  let restore: () => void = () => {};
  beforeEach(() => {
    __resetHostTimeouts();
    keysFor("openai", "openrouter");
    lines = [];
    restore = setOpsLogSink((l) => lines.push(JSON.parse(l) as Record<string, unknown>));
  });
  afterEach(() => restore());
  const tierLines = () => lines.filter((l) => l.msg === "moe.openai.service_tier");
  const CACHED = { ...USAGE, prompt_tokens_details: { cached_tokens: 4_000 } };

  it("a Fast call served on Fast is metered at the Fast rate", async () => {
    for (const reported of ["fast", "priority"]) {
      fakeHosts(chatReply(CACHED, reported));
      const r = await chat({ model: FAST, messages: ASK });
      // 6,000 * 4 + 4,000 * 0.2 + 2,000 * 20 per million
      expect(r.usd, reported).toBeCloseTo((6_000 * 4 + 4_000 * 0.2 + 2_000 * 20) / 1e6, 12);
    }
    expect(tierLines()).toEqual([]);
  });

  it("a Fast call served at Standard (OpenAI's downgrade) is metered at the Standard rate, and said", async () => {
    fakeHosts(chatReply(CACHED, "default"));
    const r = await chat({ model: FAST, messages: ASK });
    expect(r.usd).toBeCloseTo(costUsd(STANDARD, 10_000, 4_000, 2_000), 12);
    expect(tierLines()).toEqual([
      expect.objectContaining({ model: FAST, asked: "fast", served: "default" }),
    ]);
  });

  it("a Fast call whose reply names no tier is metered at the tier it asked for", async () => {
    fakeHosts(chatReply(CACHED));
    const r = await chat({ model: FAST, messages: ASK });
    expect(r.usd).toBeCloseTo(costUsd(FAST_RATE, 10_000, 4_000, 2_000), 12);
    expect(tierLines()).toEqual([]);
  });

  it("the Responses API's reported tier is read the same way", async () => {
    fakeHosts(responsesReply("default"));
    const down = await chat({ model: FAST, messages: ASK, tools: TOOLS });
    expect(down.usd).toBeCloseTo(costUsd(STANDARD, 10_000, 4_000, 2_000), 12);
    fakeHosts(responsesReply("fast"));
    const up = await chat({ model: FAST, messages: ASK, tools: TOOLS });
    expect(up.usd).toBeCloseTo(costUsd(FAST_RATE, 10_000, 4_000, 2_000), 12);
  });

  it("Standard Sol costs what it did: at the Standard rate with no tier or 'default'; at Fast only if OpenAI says so", async () => {
    for (const reported of [undefined, "default"]) {
      fakeHosts(chatReply(CACHED, reported));
      const r = await chat({ model: "gpt-6.1-sol", messages: ASK });
      expect(r.usd, String(reported)).toBeCloseTo(costUsd(STANDARD, 10_000, 4_000, 2_000), 12);
    }
    // A project whose default tier is Fast (the OpenAI console's Project Service Tier) is billed at Fast.
    fakeHosts(chatReply(CACHED, "fast"));
    const r = await chat({ model: "gpt-6.1-sol", messages: ASK });
    expect(r.usd).toBeCloseTo(costUsd(FAST_RATE, 10_000, 4_000, 2_000), 12);
    // It asked for no tier, so nothing is said.
    expect(tierLines()).toEqual([]);
  });

  it("a Fast reply for a model with no Fast price is metered at its registry price, and the gap is said", async () => {
    fakeHosts(chatReply(CACHED, "priority"));
    const r = await chat({ model: "gpt-6-luna", messages: ASK });
    expect(r.usd).toBeCloseTo(
      costUsd(MODELS["gpt-6-luna"].hosts.openai.price, 10_000, 4_000, 2_000),
      12
    );
    expect(lines.filter((l) => l.msg === "moe.cost.missing")).toEqual([
      expect.objectContaining({
        provider: "openai",
        model: "gpt-6-luna",
        what: "service_tier",
        served: "priority",
      }),
    ]);
    // Sol has a Fast price: nothing is missing.
    lines.length = 0;
    fakeHosts(chatReply(CACHED, "fast"));
    await chat({ model: "gpt-6.1-sol", messages: ASK });
    expect(lines.filter((l) => l.msg === "moe.cost.missing")).toEqual([]);
  });

  it("nothing is said for a tier the meter cannot read on either side (null, or a caller's 'auto')", async () => {
    fakeHosts(chatReply(CACHED, null as unknown as string));
    const r = await chat({ model: FAST, messages: ASK });
    expect(r.usd).toBeCloseTo(costUsd(FAST_RATE, 10_000, 4_000, 2_000), 12);
    fakeHosts(chatReply(CACHED, "default"));
    const auto = await chat({
      model: FAST,
      messages: ASK,
      hostBody: { openai: { service_tier: "auto" } },
    });
    expect(auto.usd).toBeCloseTo(costUsd(STANDARD, 10_000, 4_000, 2_000), 12);
    expect(tierLines()).toEqual([]);
  });

  it("only the ids in the tier table and only the openai host are priced by tier", () => {
    const luna = MODELS["gpt-6-luna"].hosts.openai.price;
    expect(servedPrice("openai", "gpt-6-luna", luna, "fast", "fast")).toBe(luna);
    const kimi = MODELS[KIMI].hosts.openrouter.price;
    expect(servedPrice("openrouter", "gpt-6.1-sol", kimi, "fast", "fast")).toBe(kimi);
    expect(servedPrice("openai", "gpt-6.1-sol", STANDARD, undefined, "flex")).toBe(STANDARD);
    expect(serviceTierOf("priority")).toBe("fast");
    expect(serviceTierOf("auto")).toBeNull();
  });

  it("Kimi K3.1 Pro: at what OpenRouter reports, else at the registry price", async () => {
    fakeHosts(chatReply({ ...USAGE, cost: 0.0123 }));
    expect((await chat({ model: KIMI, messages: ASK })).usd).toBe(0.0123);
    fakeHosts(chatReply());
    expect((await chat({ model: KIMI, messages: ASK })).usd).toBeCloseTo(
      costUsd(MODELS[KIMI].hosts.openrouter.price, 10_000, 0, 2_000),
      12
    );
  });

  it("estimates read the registry price: Fast at the Fast rate, Kimi at its dearest endpoint", () => {
    expect(primaryPriceOf(FAST)).toEqual(FAST_RATE);
    expect(primaryPriceOf(KIMI)).toEqual({ in: 4.6, cached: 0.32, out: 23 });
  });
});
