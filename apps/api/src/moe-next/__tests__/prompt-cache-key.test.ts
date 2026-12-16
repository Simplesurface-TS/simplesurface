/**
 * The prompt-cache key (llm.ts promptCacheKey): the same for every turn of one conversation on one tier, so the hosts
 * route a chat's turns to one replica and its static prefix (agent.ts systemPrompt: the brief and the platform rules
 * first) is read from cache on the next turn. Before 24 Nov it was a new UUID every turn. No paid call: fetch is stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CACHE_KEY_MAX, chat, promptCacheKey, type ToolSpec } from "../llm.js";
import { MOE } from "../agent.js";
import { runAgentTurn } from "../run.js";
import type { HistoryItem } from "../history-did.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("promptCacheKey", () => {
  const chatId = "5b1d0f3e-8c39-4c43-9a51-6f1e2b7a9c10";

  it("is stable per conversation and tier", () => {
    expect(promptCacheKey(chatId, "casual")).toBe(promptCacheKey(chatId, "casual"));
  });

  it("differs by conversation and by tier", () => {
    const other = "0c7f2b1a-1d2e-4f3a-8b9c-0d1e2f3a4b5c";
    expect(promptCacheKey(chatId, "casual")).not.toBe(promptCacheKey(other, "casual"));
    expect(promptCacheKey(chatId, "casual")).not.toBe(promptCacheKey(chatId, "serious"));
  });

  it("fits every host's limit and shows no id of ours", () => {
    const key = promptCacheKey(chatId, "serious");
    expect(key).toMatch(/^moe-[0-9a-f]{32}$/);
    expect(key.length).toBeLessThanOrEqual(CACHE_KEY_MAX);
    expect(CACHE_KEY_MAX).toBe(64);
    expect(key).not.toContain(chatId.slice(0, 8));
  });
});

describe("the key on the wire", () => {
  type Sent = { headers: Record<string, string>; body: Record<string, unknown> };
  function stubFetch(reply: unknown): Sent[] {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push({
          headers: init.headers as Record<string, string>,
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        });
        return new Response(JSON.stringify(reply), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    return sent;
  }
  const TOOLS: ToolSpec[] = [
    {
      type: "function",
      function: { name: "calc", description: "x", parameters: { type: "object" } },
    },
  ];
  const key = promptCacheKey("chat-1", "serious");

  it("OpenAI (Responses, with tools): sent as prompt_cache_key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "oa");
    const sent = stubFetch({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
      usage: { input_tokens: 10, output_tokens: 2 },
    });
    await chat({
      model: "gpt-6.1-sol",
      messages: [{ role: "user", content: "hi" }],
      tools: TOOLS,
      affinity: key,
    });
    expect(sent[0]!.body.prompt_cache_key).toBe(key);
    expect(sent[0]!.headers["x-session-affinity"]).toBe(key);
  });

  it("Together: sent as prompt_cache_key, the field it routes on, and as user", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const sent = stubFetch({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      usage: { prompt_tokens: 10, completion_tokens: 2, cached_tokens: 8 },
    });
    const r = await chat({
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
      affinity: key,
    });
    expect(sent[0]!.body.prompt_cache_key).toBe(key);
    expect(sent[0]!.body.user).toBe(key);
    // Some of Together's models report the cached tokens at the top of usage: they are read there too.
    expect(r.cachedTok).toBe(8);
  });

  it("an open model's host: sent as user and as the session-affinity header", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const sent = stubFetch({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    });
    await chat({
      model: "glm-5.3-flash",
      messages: [{ role: "user", content: "hi" }],
      affinity: key,
    });
    expect(sent[0]!.body.user).toBe(key);
    expect(sent[0]!.headers["x-session-affinity"]).toBe(key);
  });
});

describe("two turns of one chat send the same prefix", () => {
  /**
   * The prompt as DeepSeek V4's encoding lays it out (huggingface.co/deepseek-ai/DeepSeek-V4-Pro-0813, encoding/):
   * the system text, then the tool definitions ("## Tools", one JSON line each), then each message after its role
   * token. Enough to see where two requests stop sharing a prefix; not the exact tokens.
   */
  const rendered = (body: Record<string, unknown>): string => {
    const [system, ...rest] = body.messages as { role: string; content: string }[];
    const tools = (body.tools as { function: unknown }[] | undefined) ?? [];
    return [
      system!.content,
      tools.length
        ? `\n\n## Tools\n${tools.map((t) => JSON.stringify(t.function)).join("\n")}`
        : "",
      ...rest.map((m) => `<|${m.role}|>${m.content}`),
    ].join("");
  };
  const shared = (a: string, b: string) => {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  };

  /** Each request body sent to the host, in order; every reply is a short streamed answer. */
  function stubTogether(): Record<string, unknown>[] {
    const bodies: Record<string, unknown>[] = [];
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        const chunks = [
          { choices: [{ index: 0, delta: { content: `Answer ${bodies.length}.` } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
          { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 3 } },
        ];
        return new Response(
          chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n",
          { status: 200, headers: { "content-type": "text/event-stream" } }
        );
      })
    );
    return bodies;
  }

  it("the system prompt, the tools and the earlier turns are byte-identical; the turn's own context comes after", async () => {
    const bodies = stubTogether();
    const chatId = "5b1d0f3e-8c39-4c43-9a51-6f1e2b7a9c10";
    const cacheKey = promptCacheKey(chatId, "casual");
    // Each turn reads the workspace afresh: the briefing (and the help pages its question is about) differ.
    const turn = (question: string, briefing: string, history: HistoryItem[]) =>
      runAgentTurn({
        agent: { ...MOE, model: "deepseek-v4-pro", briefing },
        question,
        depth: "quick",
        today: "2026-11-26",
        tier: "casual",
        cacheKey,
        history,
        answerChecks: false,
      });
    const q1 = "What was EV market share in 2024?";
    const t1 = await turn(q1, "WORKSPACE\n- FILES: none yet", []);
    const q2 = "How do I share a deck with a colleague?";
    const h2: HistoryItem[] = [
      { role: "user", text: q1 },
      { role: "assistant", text: t1.answer },
    ];
    const t2 = await turn(q2, "WORKSPACE\n- FILES: ev-share.xlsx (made 1 min ago)", h2);
    await turn("And in 2025?", "WORKSPACE\n- FILES: ev-share.xlsx, ev-deck.pptx", [
      ...h2,
      { role: "user", text: q2 },
      { role: "assistant", text: t2.answer },
    ]);
    expect(bodies).toHaveLength(3);
    const [b1, b2, b3] = bodies as [Record<string, unknown>, ...Record<string, unknown>[]];

    // One routing key for every turn of the chat, in the field Together reads.
    for (const b of bodies) expect(b.prompt_cache_key).toBe(cacheKey);
    // The system message and the tool list: the same bytes on every turn, and nothing of this turn's in them.
    const system = (b: Record<string, unknown>) =>
      (b.messages as { content: string }[])[0]!.content;
    expect(system(b2!)).toBe(system(b1));
    expect(system(b3!)).toBe(system(b1));
    expect(JSON.stringify(b2!.tools)).toBe(JSON.stringify(b1.tools));
    expect(system(b1)).not.toContain("WORKSPACE");
    expect(system(b1)).not.toContain("WHAT YOU CAN DO");
    // The turn's own context heads its message, after the earlier turns.
    const last = (b: Record<string, unknown>) =>
      (b.messages as { content: string }[]).at(-1)!.content;
    expect(last(b2!)).toMatch(/^WHAT YOU CAN DO/);
    expect(last(b2!)).toContain("ev-share.xlsx (made 1 min ago)");

    // What the host can read from its cache on round 1: the prefix the earlier requests already sent.
    const p1 = rendered(b1);
    const p2 = rendered(b2!);
    const p3 = rendered(b3!);
    const head = system(b1) + rendered({ messages: [{ content: "" }], tools: b1.tools });
    // Turn 2 shares the system prompt and every tool definition with turn 1.
    expect(shared(p1, p2)).toBeGreaterThanOrEqual(head.length);
    // Turn 3 shares those and the whole first exchange with turn 2 (the history is the same bytes too).
    const firstExchange = `<|user|>${q1}<|assistant|>${t1.answer}`;
    expect(shared(p2, p3)).toBeGreaterThanOrEqual(head.length + firstExchange.length);
    expect(p3.slice(head.length).startsWith(firstExchange)).toBe(true);
  });
});
