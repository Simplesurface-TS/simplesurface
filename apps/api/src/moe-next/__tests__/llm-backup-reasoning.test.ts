/**
 * A call that falls over to OpenRouter thinks as it does on the primary host (26 Nov). Research rounds name no effort;
 * Together then runs DeepSeek V4 Pro at the model's default ("low"), and OpenRouter's hosts at their own: 12-26 Nov a
 * round that fell over wrote ~16,000 output tokens (3 of 5 on live hit the 16,000 cap), 8.2¢ against 1.7¢, and its turn
 * took 207 s against 33 s (median). OpenRouter is now sent the primary's effort, with the same output allowance and
 * request as the primary. The hosts are fakes: the primary refuses (404) or never starts, OpenRouter streams an answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHostTimeouts, chat, type CallOpts, type ToolSpec } from "../llm.js";
import { MODELS } from "../models.js";

type Sent = { host: string; body: Record<string, unknown> };

/** OpenRouter's streamed answer: one token, the finish, its usage, [DONE]. */
function orAnswer(): Response {
  const chunks = [
    { choices: [{ index: 0, delta: { content: "ok" } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 2, cost: 0.0001 } },
  ];
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** The primary (Together) refuses at once; OpenRouter answers. Every body sent is kept, by host. */
function fakeHosts(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const host = new URL(url).hostname;
      sent.push({ host, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      if (host.includes("together"))
        return new Response("Model not found, inaccessible, and/or not deployed", { status: 404 });
      return orAnswer();
    })
  );
  return sent;
}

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
/** A research round as run.ts sends it: tools, tool choice, its output allowance, no effort. */
const round = (extra: Partial<CallOpts> = {}): CallOpts => ({
  model: "deepseek-v4-pro",
  messages: [
    { role: "system", content: "You are Moe." },
    { role: "user", content: "EV share in 2024?" },
  ],
  tools: TOOLS,
  toolChoice: "auto",
  maxTokens: 16_000,
  affinity: "moe-0123456789abcdef0123456789abcdef",
  ...extra,
});
const of = (sent: Sent[], host: string) => sent.find((s) => s.host.includes(host))!.body;

describe("moe-next chat — the backup host thinks as the primary does", () => {
  beforeEach(() => {
    __resetHostTimeouts();
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "or");
    vi.stubEnv("FIREWORKS_API_KEY", "");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("a research round that falls over: OpenRouter gets the primary's effort and the same request", async () => {
    const sent = fakeHosts();
    const res = await chat(round());
    expect(res.host).toBe("openrouter");
    const primary = of(sent, "together");
    const backup = of(sent, "openrouter");
    // The primary is sent no effort (the model's default, "low"): unchanged.
    expect(primary).not.toHaveProperty("reasoning");
    expect(primary).not.toHaveProperty("reasoning_effort");
    // OpenRouter is told that effort, in its own form, instead of picking its hosts' default.
    expect(MODELS["deepseek-v4-pro"].backupEffort).toBe("low");
    expect(backup.reasoning).toEqual({ effort: "low" });
    // The same output allowance, sampling, tools and conversation as the primary.
    for (const k of ["max_tokens", "temperature", "tools", "tool_choice", "messages", "user"])
      expect(backup[k]).toEqual(primary[k]);
    expect(backup.max_tokens).toBe(16_000);
    // OpenRouter's own routing fields stay.
    expect(backup.provider).toEqual({ data_collection: "deny", allow_fallbacks: true });
  });

  it("the same when the primary is slow to start (the first-token deadline)", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const host = new URL(url).hostname;
        sent.push({ host, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        if (host.includes("openrouter")) return orAnswer();
        // Together: headers, then nothing until the call is cut.
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            init.signal?.addEventListener("abort", () =>
              ctrl.error(new DOMException("The operation was aborted.", "AbortError"))
            );
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      })
    );
    const call = chat(round());
    await vi.advanceTimersByTimeAsync(13_000);
    const res = await call;
    expect(res.host).toBe("openrouter");
    expect(of(sent, "openrouter").reasoning).toEqual({ effort: "low" });
    expect(of(sent, "openrouter").max_tokens).toBe(of(sent, "together").max_tokens);
  });

  it("a call's own effort goes to both hosts, each in its own form", async () => {
    const sent = fakeHosts();
    await chat(round({ effort: "high" }));
    expect(of(sent, "together").reasoning_effort).toBe("high");
    expect(of(sent, "openrouter").reasoning).toEqual({ effort: "high" });
  });

  it("a caller that turns thinking off on OpenRouter still wins (run.ts THINK_LESS, voice.ts)", async () => {
    const sent = fakeHosts();
    await chat(
      round({
        effort: "low",
        hostBody: {
          together: { reasoning_effort: undefined, reasoning: { enabled: false } },
          openrouter: { reasoning: { enabled: false } },
        },
      })
    );
    expect(of(sent, "openrouter").reasoning).toEqual({ enabled: false });
  });

  it("a model with no known primary effort is sent none, as before", async () => {
    const sent = fakeHosts();
    await chat(round({ model: "minimax-m3" }));
    expect(of(sent, "openrouter")).not.toHaveProperty("reasoning");
  });
});
