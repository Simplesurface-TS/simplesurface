/**
 * The In-depth turn's time (10 Nov run, gpt-6.1-sol; step timings in the sprint's slow-indepth-10nov record). Two
 * replays, the model scripted and the clock fake, no paid call:
 *
 * - Round 107588a0: the answer was written 104 s in, then the claim check held it for 175 s (two checker batches of
 *   172 s and 175 s on the checker's fallback host). The check now gives its checker a time limit
 *   (setting:check.judge_timeout_ms); a batch not back by then stays unchecked, the path a failed batch already took.
 * - Round 0e3697bd: the research ran 16 rounds and was still calling tools at 199 s, under an In-depth time budget of
 *   12 minutes that never binds. With the time budget the turn can afford, the time stop removes the tools as the
 *   rounds stop does, and Moe is told the rounds left the same way first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

/** How long each research round takes (fake clock), and every research call's messages as sent. */
const script = { roundMs: 0 };
const calls: CallOpts[] = [];
/** The checker: how long the batch whose first claim is `i` takes, and the verdict it gives each claim. */
const judgeMs = new Map<number, number>();
const verdicts = new Map<number, string>();

const result = (
  model: CallOpts["model"],
  extra: Partial<CallResult> & { tool?: boolean; content?: string | null } = {}
): CallResult => {
  const { tool, content, ...rest } = extra;
  return {
    message: {
      role: "assistant",
      content: content ?? null,
      ...(tool
        ? {
            tool_calls: [
              {
                id: `c${calls.length}`,
                type: "function" as const,
                function: {
                  name: "calculate",
                  arguments: JSON.stringify({ expression: "2 + 2", label: "sum" }),
                },
              },
            ],
          }
        : {}),
    },
    finish: "stop",
    host: "openrouter",
    model,
    ms: 1,
    inTok: 10,
    cachedTok: 0,
    outTok: 5,
    thinkTok: 0,
    usd: 0.0001,
    ...rest,
  };
};

vi.mock("../llm.js", () => ({
  // A research model that keeps researching until the tools are taken away, as 0e3697bd did.
  chat: vi.fn(async (o: CallOpts) => {
    // The loop grows one messages list: each call's is kept as it was sent.
    calls.push({ ...o, messages: [...o.messages] });
    if (o.toolChoice === "none") return result(o.model, { content: "Two and two make 4." });
    vi.setSystemTime(Date.now() + script.roundMs);
    return result(o.model, { tool: true, ms: script.roundMs });
  }),
  // The checker: each batch answers after its scripted time, or is cancelled by the check's time limit.
  chatJSON: vi.fn(async (o: CallOpts) => {
    const ids = [...String(o.messages[1]!.content).matchAll(/### Claim (\d+)/g)].map((m) =>
      Number(m[1])
    );
    const ms = judgeMs.get(ids[0]!) ?? 1_000;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      o.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          reject(o.signal!.reason);
        },
        { once: true }
      );
    });
    return {
      data: { results: ids.map((i) => ({ i, verdict: verdicts.get(i) ?? "supported" })) },
      calls: [result(o.model, { ms })],
    };
  }),
}));

import { judge, JUDGE_TIMEOUT_MS } from "../check.js";
import type { Claim } from "../cite.js";
import { newEvidence } from "../evidence.js";
import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import type { Activity } from "../tools.js";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";

const claim = (i: number): Claim => ({
  i,
  raw: `Claim ${i} reached USD 4.2 billion [S1.1].`,
  text: `Claim ${i} reached USD 4.2 billion.`,
  cites: ["S1.1"],
  missingNumbers: [],
  uncitedNumbers: [],
});
/** 17 claims: three batches of the default eight, as 107588a0's check made three checker calls. */
const claims = () => Array.from({ length: 17 }, (_, k) => claim(k + 1));

/** The check of `cs`, run on the fake clock: how long it held the answer. */
async function timedJudge(cs: Claim[]): Promise<number> {
  const t0 = Date.now();
  const done = judge(cs, newEvidence(), "deepseek-v4-pro", () => {}).then(() => Date.now());
  await vi.advanceTimersByTimeAsync(300_000);
  return (await done) - t0;
}
/** The check as it ran before this change: only the 240 s call limit stood between a slow checker and the answer. */
const asBefore = <T>(fn: () => T): T =>
  withContentScope(
    {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["setting:check.judge_timeout_ms", 240_000]]),
      draftOf: null,
    },
    fn
  );

describe("the claim check's time limit (round 107588a0)", () => {
  beforeEach(() => {
    judgeMs.clear();
    verdicts.clear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const replay107588a0 = () => {
    // The three checker calls after Together's 402: 25.9 s, 172.2 s and 174.6 s.
    judgeMs.set(1, 25_931);
    judgeMs.set(9, 172_167);
    judgeMs.set(17, 174_631);
  };

  it("before: the slowest batch held the answer for 175 s", async () => {
    replay107588a0();
    const cs = claims();
    const held = await asBefore(() => timedJudge(cs));
    expect(held).toBe(174_631);
    expect(cs.every((c) => c.verdict === "supported")).toBe(true);
  });

  it("after: the check ends at its time limit; the batch back in time keeps its verdicts, the late ones stay unchecked", async () => {
    replay107588a0();
    const cs = claims();
    const held = await timedJudge(cs);
    expect(JUDGE_TIMEOUT_MS).toBe(60_000);
    expect(held).toBe(60_000);
    expect(cs.slice(0, 8).every((c) => c.verdict === "supported")).toBe(true);
    // Never shown as checked: a late batch is "unchecked", as a failed batch is.
    expect(cs.slice(8).every((c) => c.verdict === "unchecked")).toBe(true);
  });

  it("a check at normal speed is untouched: every verdict kept, a failing one still fails (round c3203d5a: 14, 26, 26 s)", async () => {
    judgeMs.set(1, 13_869);
    judgeMs.set(9, 26_141);
    judgeMs.set(17, 26_350);
    verdicts.set(3, "unsupported");
    verdicts.set(12, "partial");
    const cs = claims();
    const held = await timedJudge(cs);
    expect(held).toBe(26_350);
    expect(cs[2]!.verdict).toBe("unsupported");
    expect(cs[11]!.verdict).toBe("partial");
    expect(cs.filter((c) => c.verdict === "supported")).toHaveLength(15);
    expect(cs.some((c) => c.verdict === "unchecked")).toBe(false);
  });

  it("a late batch never passes code's figure check either: a missing figure on a timely claim is still partial", async () => {
    judgeMs.set(1, 5_000);
    judgeMs.set(9, 90_000);
    const cs = claims().slice(0, 9);
    cs[0]!.missingNumbers = ["4.2"];
    cs[8]!.missingNumbers = ["4.2"];
    await timedJudge(cs);
    expect(cs[0]!.verdict).toBe("partial");
    expect(cs[8]!.verdict).toBe("unchecked");
  });
});

describe("the research time stop is announced like the rounds stop (round 0e3697bd)", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  const turn = (budget: { rounds: number; minutes: number }) => {
    const steps: Activity[] = [];
    return {
      steps,
      run: runAgentTurn({
        agent: MOE,
        question: "What have US tariffs actually cost since 2025?",
        depth: "deep",
        tier: "serious",
        budget: { ...budget, searches: 27, reads: 21 },
        today: "2026-11-10",
        answerChecks: false,
        onActivity: (a) => steps.push(a),
      }),
    };
  };
  /** The heads-up line on each research round's last tool reply, in order (null: none). */
  const headsUps = () =>
    calls
      .filter((c) => c.toolChoice === "auto")
      .slice(1)
      .map((c) => {
        const last = c.messages[c.messages.length - 1]!;
        const m = String(last.content).match(/\((\d+) tool rounds? left/);
        return m ? Number(m[1]) : null;
      });

  it("before (12 minutes, In-depth deep's budget today): 24 rounds of 11.5 s, past 4 minutes, never told of the time", async () => {
    script.roundMs = 11_500;
    const t = turn({ rounds: 24, minutes: 12 });
    const res = await t.run;
    const research = calls.filter((c) => c.toolChoice === "auto");
    expect(research).toHaveLength(24);
    expect(research.length * script.roundMs).toBeGreaterThan(240_000);
    // Told only by the count, two rounds before its end.
    expect(headsUps().filter((n) => n !== null)).toEqual([2, 1]);
    expect(res.stats.forcedWrite).toBe(true);
  });

  it("after (2 minutes): told 2, then 1 round left by time; the tools go at 2 minutes and the answer is still written", async () => {
    script.roundMs = 11_500;
    const t = turn({ rounds: 24, minutes: 2 });
    const res = await t.run;
    const research = calls.filter((c) => c.toolChoice === "auto");
    // Rounds start at 0, 11.5 … 115 s: eleven of them, then the write.
    expect(research).toHaveLength(11);
    expect(headsUps()).toEqual([null, null, null, null, null, null, null, null, 2, 1]);
    expect(calls[calls.length - 1]!.toolChoice).toBe("none");
    expect(res.stats.forcedWrite).toBe(true);
    expect(t.steps.map((s) => s.line)).toContain("budget.research");
    expect(res.answer).toContain("4");
  });

  it("a fast turn far from its time is told by the count only, as before", async () => {
    script.roundMs = 1_000;
    const t = turn({ rounds: 3, minutes: 5 });
    await t.run;
    expect(headsUps()).toEqual([2, 1]);
  });
});
