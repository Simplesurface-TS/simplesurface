/**
 * The first-token deadline (25 Nov: "when the main provider is slow, switch to the backup"). Chat-completions calls are
 * read as a stream, and the wait on a host is timed to its first token, not to the whole answer: no token by the
 * deadline and the same request goes to the backup host once; a long answer that is flowing is never cut. Every host
 * here is a fake that streams server-sent events on a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetHostTimeouts,
  chat,
  FIRST_TOKEN_BUILD_MS,
  FIRST_TOKEN_MS,
  firstByteMs,
  StreamAssembler,
  type CallResult,
} from "../llm.js";
import { setOpsLogSink } from "../../lib/ops-log.js";
import { recordCalls } from "../call-capture.js";
import { memoryTraceStore, startTurnRecord } from "../trace.js";

/** One thing a fake host sends, `at` ms after it is asked: a `data:` chunk, a comment (a keep-alive) or the end. */
type Ev = { at: number; data?: unknown; comment?: string; end?: true };

const token = (content: string) => ({ choices: [{ index: 0, delta: { content } }] });
const finish = (reason = "stop") => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const usage = (prompt: number, completion: number, cost?: number) => ({
  choices: [],
  usage: {
    prompt_tokens: prompt,
    completion_tokens: completion,
    ...(cost === undefined ? {} : { cost }),
  },
});

/** A fake host's streamed reply: headers at once (as a real stream sends them), then each event on the fake clock. */
function stream(events: Ev[], init: RequestInit, aborted?: () => void): Response {
  const enc = new TextEncoder();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const e of events)
        timers.push(
          setTimeout(() => {
            try {
              if (e.end) ctrl.close();
              else if (e.comment !== undefined) ctrl.enqueue(enc.encode(`: ${e.comment}\n\n`));
              else
                ctrl.enqueue(
                  enc.encode(
                    `data: ${typeof e.data === "string" ? e.data : JSON.stringify(e.data)}\n\n`
                  )
                );
            } catch {
              // already cut
            }
          }, e.at)
        );
      // A real fetch's body errors when its signal aborts; the fake does the same.
      init.signal?.addEventListener("abort", () => {
        timers.forEach(clearTimeout);
        aborted?.();
        try {
          ctrl.error(new DOMException("The operation was aborted.", "AbortError"));
        } catch {
          // already closed
        }
      });
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A reply that starts at `startAt` and sends `parts` one every `everyMs`, then its usage and [DONE]. */
function answer(
  parts: string[],
  o: { startAt: number; everyMs: number; usage: ReturnType<typeof usage> }
): Ev[] {
  const ev: Ev[] = [{ at: 0, comment: "OPENROUTER PROCESSING" }];
  parts.forEach((p, i) => ev.push({ at: o.startAt + i * o.everyMs, data: token(p) }));
  const last = o.startAt + parts.length * o.everyMs;
  ev.push({ at: last, data: finish() }, { at: last, data: o.usage }, { at: last, data: "[DONE]" });
  ev.push({ at: last, end: true });
  return ev;
}

/** A host that sends its headers and keep-alives but never a token. */
const neverStarts: Ev[] = Array.from({ length: 40 }, (_, i) => ({
  at: i * 5_000,
  comment: "keep-alive",
}));

function track(call: Promise<CallResult>) {
  const t: { res?: CallResult; err?: Error } = {};
  call.then(
    (r) => (t.res = r),
    (e: Error) => (t.err = e)
  );
  return t;
}

const ask = (extra: Partial<Parameters<typeof chat>[0]> = {}) =>
  chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }], ...extra });

describe("moe-next chat — the first-token deadline", () => {
  beforeEach(() => {
    __resetHostTimeouts();
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "or");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks for a stream, with the usage on its last chunk", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return stream(answer(["ok"], { startAt: 1, everyMs: 1, usage: usage(10, 1) }), init);
      })
    );
    const res = await ask();
    expect(res.message.content).toBe("ok");
    expect(bodies[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("(a) a primary slow to start: cut at 12 s, the same request answered once by the backup", async () => {
    const hosts: string[] = [];
    const sent: string[] = [];
    let primaryCut = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        hosts.push(new URL(url).hostname);
        sent.push(
          JSON.stringify((JSON.parse(String(init.body)) as { messages: unknown }).messages)
        );
        return url.includes("together")
          ? stream(neverStarts, init, () => (primaryCut = true))
          : stream(
              answer(["from ", "the backup"], {
                startAt: 500,
                everyMs: 100,
                usage: usage(100, 10),
              }),
              init
            );
      })
    );
    const lines: Record<string, unknown>[] = [];
    const restore = setOpsLogSink((l) => lines.push(JSON.parse(l) as Record<string, unknown>));
    vi.useFakeTimers();
    try {
      const askedAt = Date.now();
      const t = track(ask({ maxTokens: 16_000 }));
      await vi.advanceTimersByTimeAsync(FIRST_TOKEN_MS - 100);
      expect(t.res).toBeUndefined();
      expect(hosts).toEqual(["api.together.xyz"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.res?.host).toBe("openrouter");
      expect(t.res?.message.content).toBe("from the backup");
      expect(primaryCut).toBe(true);
      // Once on the backup, with the very same request.
      expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
      expect(sent[1]).toBe(sent[0]);
      // The switch rides on the result (the turn record writes it as its own row) and is logged, with the provider,
      // the model, the wait and the call's kind.
      expect(t.res?.attempts).toEqual([
        {
          host: "together",
          startedAt: askedAt,
          ms: FIRST_TOKEN_MS,
          why: "slow",
          error: "together sent no reply in 12 s",
          kind: "run",
        },
      ]);
      expect(lines).toEqual([
        expect.objectContaining({
          msg: "moe.host.failover",
          model: "deepseek-v4-pro",
          from: "together",
          to: "openrouter",
          why: "slow",
          waitedMs: FIRST_TOKEN_MS,
          kind: "run",
        }),
      ]);
    } finally {
      restore();
    }
  });

  it("(a) a slow start is not an outage: the next call asks the primary first again", async () => {
    let slow = true;
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        hosts.push(new URL(url).hostname);
        return url.includes("together") && slow
          ? stream(neverStarts, init)
          : stream(answer(["ok"], { startAt: 10, everyMs: 10, usage: usage(10, 1) }), init);
      })
    );
    vi.useFakeTimers();
    const t = track(ask());
    await vi.advanceTimersByTimeAsync(FIRST_TOKEN_MS + 1_000);
    expect(t.res?.host).toBe("openrouter");
    slow = false;
    hosts.length = 0;
    const next = track(ask());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(next.res?.host).toBe("together");
    expect(hosts).toEqual(["api.together.xyz"]);
  });

  it("(b) a long answer that is flowing is never cut: not at 12 s, not at the old 240 s call limit", async () => {
    const parts = Array.from({ length: 60 }, (_, i) => `p${i} `);
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        hosts.push(new URL(url).hostname);
        // First token at 2 s, then one every 10 s: 600 s of writing.
        return stream(
          answer(parts, { startAt: 2_000, everyMs: 10_000, usage: usage(1_000, 6_000) }),
          init
        );
      })
    );
    vi.useFakeTimers();
    const t = track(ask());
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.res).toBeUndefined();
    expect(t.err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(310_000);
    expect(t.err).toBeUndefined();
    expect(t.res?.host).toBe("together");
    expect(t.res?.message.content).toBe(parts.join(""));
    expect(t.res?.finish).toBe("stop");
    expect(t.res?.attempts).toBeUndefined();
    expect(t.res?.outTok).toBe(6_000);
    expect(hosts).toEqual(["api.together.xyz"]);
  });

  it("(b) a thinking model's reasoning is its first token: a long think is not a slow start", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes("together")
          ? stream(
              [
                ...Array.from({ length: 30 }, (_, i) => ({
                  at: 1_000 + i * 1_000,
                  data: { choices: [{ index: 0, delta: { reasoning_content: "hmm " } }] },
                })),
                { at: 31_000, data: token("answer") },
                { at: 31_000, data: finish() },
                { at: 31_000, data: usage(10, 40) },
                { at: 31_000, end: true as const },
              ],
              init
            )
          : stream(answer(["backup"], { startAt: 1, everyMs: 1, usage: usage(1, 1) }), init)
      )
    );
    vi.useFakeTimers();
    const t = track(ask());
    await vi.advanceTimersByTimeAsync(32_000);
    expect(t.res?.host).toBe("together");
    expect(t.res?.message.content).toBe("answer");
    expect(t.res?.message.reasoning_content).toBe("hmm ".repeat(30));
  });

  it("(c) the backup slow too: a clear error naming both, as today, once the backup's full wait is spent", async () => {
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        hosts.push(new URL(url).hostname);
        return stream(neverStarts, init);
      })
    );
    vi.useFakeTimers();
    const t = track(ask());
    // The backup, the last host, is not held to the deadline: it gets the full wait.
    await vi.advanceTimersByTimeAsync(FIRST_TOKEN_MS + firstByteMs({}) - 1_000);
    expect(t.err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.res).toBeUndefined();
    expect(t.err?.message).toBe(
      "together sent no reply in 12 s; fallback: openrouter sent no reply in 75 s"
    );
    expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
  });

  it("(d) only the call that answered is charged: the cut primary is recorded at $0, the backup at its charge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes("together")
          ? // Had it been read to the end, its usage would have priced it high: it never is.
            stream(
              [
                ...neverStarts.slice(0, 4),
                { at: 20_000, data: token("late") },
                { at: 20_000, data: finish() },
                { at: 20_000, data: usage(1_000_000, 1_000_000) },
                { at: 20_000, end: true as const },
              ],
              init
            )
          : stream(
              answer(["ok"], { startAt: 100, everyMs: 100, usage: usage(1_000, 100, 0.0042) }),
              init
            )
      )
    );
    const store = memoryTraceStore();
    const rec = startTurnRecord({
      runId: "11111111-1111-4111-8111-111111111111",
      roundId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "33333333-3333-4333-8333-333333333333",
      store,
      env: { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" },
    });
    vi.useFakeTimers();
    const t = track(recordCalls(rec, "job", () => ask()));
    await vi.advanceTimersByTimeAsync(FIRST_TOKEN_MS + 1_000);
    vi.useRealTimers();
    expect(t.res?.host).toBe("openrouter");
    // What the call costs is the answering host's own charge, nothing of the cut one's.
    expect(t.res?.usd).toBe(0.0042);
    expect(t.res?.inTok).toBe(1_000);
    await rec.finish({ ok: true });
    const rows = store.rows.filter((r) => r.kind === "model");
    expect(rows.map((r) => [r.host, r.usd])).toEqual([
      ["together", 0],
      ["openrouter", 0.0042],
    ]);
    expect(rows[0]!.tokens).toBeNull();
    expect(rows[0]!.output).toMatchObject({
      finish: "error",
      hostFailed: { why: "slow", waitedMs: FIRST_TOKEN_MS, kind: "run" },
    });
  });

  it("a build step (files lane) gets the longer deadline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes("together")
          ? stream(answer(["built"], { startAt: 20_000, everyMs: 10, usage: usage(10, 1) }), init)
          : stream(answer(["backup"], { startAt: 1, everyMs: 1, usage: usage(1, 1) }), init)
      )
    );
    vi.useFakeTimers();
    const t = track(ask({ lane: "files" }));
    await vi.advanceTimersByTimeAsync(21_000);
    expect(t.res?.host).toBe("together");
    expect(t.res?.message.content).toBe("built");
    expect(FIRST_TOKEN_BUILD_MS).toBeGreaterThan(20_000);
  });

  it("a caller's own deadline wins", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes("together")
          ? stream(neverStarts, init)
          : stream(answer(["backup"], { startAt: 1, everyMs: 1, usage: usage(1, 1) }), init)
      )
    );
    vi.useFakeTimers();
    const t = track(ask({ firstTokenMs: 3_000 }));
    await vi.advanceTimersByTimeAsync(3_500);
    expect(t.res?.host).toBe("openrouter");
    expect(t.res?.attempts?.[0]?.ms).toBe(3_000);
  });

  it("a mid-stream error from the host goes to the backup", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes("together")
          ? stream(
              [
                { at: 10, data: { error: { message: "upstream overloaded", code: 502 } } },
                { at: 10, end: true },
              ],
              init
            )
          : stream(answer(["backup"], { startAt: 1, everyMs: 1, usage: usage(1, 1) }), init)
      )
    );
    const res = await ask();
    expect(res.host).toBe("openrouter");
    expect(res.attempts?.[0]).toMatchObject({ host: "together", why: 502 });
  });

  it("a narration line is not streamed: it keeps its own short time limit", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "line" } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
          { status: 200 }
        );
      })
    );
    const res = await ask({ lane: "narration" });
    expect(res.message.content).toBe("line");
    expect(bodies[0]).not.toHaveProperty("stream");
  });
});

describe("StreamAssembler", () => {
  it("assembles tool calls sent in pieces, with the text, the finish and the usage, in a whole reply's shape", () => {
    const a = new StreamAssembler();
    const push = (c: unknown) => a.push(JSON.stringify(c), "together");
    push({ choices: [{ delta: { role: "assistant", content: "" } }] });
    expect(a.started).toBe(false);
    push({ choices: [{ delta: { content: "Looking " } }] });
    expect(a.started).toBe(true);
    push({ choices: [{ delta: { content: "it up." } }] });
    push({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "c1", type: "function", function: { name: "search", arguments: "" } },
            ],
          },
        },
      ],
    });
    push({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] } }],
    });
    push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] });
    push({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 1, id: "c2", function: { name: "read", arguments: "{}" } }],
          },
        },
      ],
    });
    push({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    push({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 7, cost: 0.001 } });
    a.push("[DONE]", "together");
    expect(a.complete).toBe(true);
    expect(a.result()).toEqual({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: "Looking it up.",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "search", arguments: '{"q":"x"}' } },
              { id: "c2", type: "function", function: { name: "read", arguments: "{}" } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 50, completion_tokens: 7, cost: 0.001 },
    });
  });

  it("reads Groq's usage, and refuses a chunk that is not JSON", () => {
    const a = new StreamAssembler();
    a.push(
      JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        x_groq: { usage: { prompt_tokens: 3, completion_tokens: 2 } },
      }),
      "groq"
    );
    expect(a.result().usage).toEqual({ prompt_tokens: 3, completion_tokens: 2 });
    expect(() => a.push("{not json", "groq")).toThrow(/not JSON/);
  });
});
