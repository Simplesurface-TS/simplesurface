/**
 * The maker's per-tier limits (models.ts makerLimits) in the loop, with a fake model at gpt-6.1-sol's prices ($2 in,
 * $10 out per million) and a fake box: no paid call, no network, no docker.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { makerLimitsFor } from "../../moe-next/models.js";
import { makeFile, NO_CODE } from "../loop.js";
import type { BoxDriver, BoxRun, BoxSession } from "../types.js";

const SCRIPT = "```python\nprint('built')\n```";
const SONNET = "gpt-6.1-sol" as const;

type Reply = Partial<CallResult> & { text?: string };

/** A model that answers from `replies` in order (the last one repeats); `delayMs` makes each call slow (fake timers). */
function fakeModel(replies: Reply[], delayMs = 0) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    const { text, ...r } = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      message: { role: "assistant", content: text ?? SCRIPT },
      finish: "stop",
      host: "openai",
      model: o.model,
      ms: 7,
      inTok: 1000,
      cachedTok: 0,
      outTok: 500,
      thinkTok: 0,
      usd: 0.02,
      ...r,
    };
  };
  return { chat, calls };
}

const CLEAN: BoxRun = {
  exit: 0,
  timedOut: false,
  seconds: 1,
  stdout: "Built.",
  stderr: "",
  files: [{ name: "orders.xlsx", bytes: Buffer.from("PK fake") }],
  checks: { type: "xlsx", file: "orders.xlsx", problems: [], details: {} },
};

const fakeBox = (): BoxDriver => ({
  kind: "fake",
  async open() {
    const s: BoxSession = {
      describeInputs: async () => ({}),
      run: async () => CLEAN,
      close: async () => {},
    };
    return s;
  },
});

const INPUT = {
  format: "xlsx" as const,
  request: "Clean this up so I can use it.",
  answer: "Revenue was 3,454 [1].",
};

/** What the live run did: a first reply cut off with no code, about 28 cents of the serious maker model. */
const CUT_OFF_FIRST: Reply[] = [
  { text: "thinking, no code", finish: "length", outTok: 24_000, thinkTok: 23_900, usd: 0.28 },
  { usd: 0.05 },
];

describe("the cut-off retry's room", () => {
  it("a cap with less than the first call's room left stops capped: no second call", async () => {
    const m = fakeModel(CUT_OFF_FIRST);
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox() },
      { model: SONNET, capUsd: 0.5 }
    );
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.maxTokens).toBe(24_000);
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    // Nothing ran: the line says no code was written (walk 18 Nov), not a note about checks that never ran.
    expect(out.stopNote).toBe(NO_CODE.cut_off);
    expect(out.spentUsd).toBeCloseTo(0.28);
  });

  it("with the room, the retry gets twice the output allowance", async () => {
    const m = fakeModel(CUT_OFF_FIRST);
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox() },
      { model: SONNET, capUsd: 1.5, maxTokens: 32_000 }
    );
    expect(m.calls).toHaveLength(2);
    expect(m.calls[0]!.maxTokens).toBe(32_000);
    expect(m.calls[1]!.maxTokens).toBe(64_000);
    expect(out.outcome).toBe("clean");
    expect(out.rounds[0]).toMatchObject({ retried: true });
  });

  it("a retry the cap clamps to the first call's room or more still goes ahead", async () => {
    // Cap 0.7: after 0.28 about 0.41 is left, 41,000 tokens at $10/M: more than the first call's 24,000, less than 48,000.
    const m = fakeModel(CUT_OFF_FIRST);
    await makeFile(INPUT, { chat: m.chat, box: fakeBox() }, { model: SONNET, capUsd: 0.7 });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1]!.maxTokens).toBeGreaterThanOrEqual(24_000);
    expect(m.calls[1]!.maxTokens).toBeLessThan(48_000);
  });
});

describe("the limits reach every call", () => {
  it("each call gets the limit's output allowance, and a timeout of min(timeMs, 15 min)", async () => {
    const serious = makerLimitsFor("serious");
    const m = fakeModel([{ text: "no code", finish: "length", usd: 0.01 }, {}]);
    await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox() },
      {
        model: SONNET,
        capUsd: serious.capUsd,
        timeMs: serious.timeMs,
        maxTokens: serious.maxTokens,
      }
    );
    expect(m.calls.length).toBeGreaterThanOrEqual(2);
    expect(m.calls[0]!.maxTokens).toBe(serious.maxTokens);
    expect(serious.timeMs).toBeGreaterThan(900_000);
    for (const c of m.calls) expect(c.timeoutMs).toBe(900_000);

    const short = fakeModel([{}]);
    await makeFile(INPUT, { chat: short.chat, box: fakeBox() }, { timeMs: 5 * 60_000 });
    expect(short.calls[0]!.timeoutMs).toBe(300_000);
  });

  it("with no limits given the casual constants stand: 24,000 tokens, 10 minutes", async () => {
    const m = fakeModel([{}]);
    await makeFile(INPUT, { chat: m.chat, box: fakeBox() });
    expect(m.calls[0]!.maxTokens).toBe(24_000);
    expect(m.calls[0]!.timeoutMs).toBe(600_000);
  });
});

describe("progress while a call is in flight", () => {
  afterEach(() => vi.useRealTimers());

  it("ticks every 10 s with how long the call has gone, and leaves no timer running", async () => {
    vi.useFakeTimers();
    const m = fakeModel([{}], 25_000);
    const labels: string[] = [];
    const p = makeFile(
      INPUT,
      {
        chat: m.chat,
        box: fakeBox(),
        onProgress: (x) => {
          if (x.label) labels.push(x.label);
        },
      },
      { model: SONNET }
    );
    await vi.advanceTimersByTimeAsync(25_000);
    const out = await p;
    expect(out.outcome).toBe("clean");
    expect(labels).toContain("Round 1");
    expect(labels).toContain("Round 1: writing · 10 s");
    expect(labels).toContain("Round 1: writing · 20 s");
    expect(labels.some((l) => l.includes("30 s"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the ticker when the call fails", async () => {
    vi.useFakeTimers();
    const chat = async (): Promise<CallResult> => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      throw new Error("host down");
    };
    const settled = makeFile(INPUT, { chat, box: fakeBox(), onProgress: () => {} }).then(
      () => "ok",
      (e: Error) => e.message
    );
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await settled).toBe("host down");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("what a call leaves behind", () => {
  it("the trace step carries the tokens and the finish; the log hears one line per call", async () => {
    const m = fakeModel(CUT_OFF_FIRST);
    const log = vi.fn();
    const out = await makeFile(
      INPUT,
      { chat: m.chat, box: fakeBox(), log },
      { model: SONNET, capUsd: 1.5 }
    );
    const calls = log.mock.calls.filter(([msg]) => msg === "file-maker: call");
    expect(calls).toHaveLength(m.calls.length);
    expect(calls[0]![1]).toEqual({
      step: "Round 1: writing",
      ms: 7,
      usd: 0.28,
      finish: "length",
      outTok: 24_000,
      thinkTok: 23_900,
      inTok: 1000,
      host: "openai",
    });
    expect(out.trace[0]!.note).toBe("outTok 24000, thinkTok 23900, inTok 1000, finish length");
    expect(out.trace[1]!.note).toBe("outTok 500, thinkTok 0, inTok 1000, finish stop");
  });
});
