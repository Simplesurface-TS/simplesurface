/**
 * R1: a silent model host costs seconds, not minutes, and shows in the turn record. The research rounds wait a short,
 * flat time for a host to start answering (the forced write keeps its grown wait); each host the call gave up on is its
 * own row; the wait on it does not spend the research time; and the strip says the service was slow instead of
 * "Research budget reached". The model is scripted; no paid call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, HostAttempt } from "../llm.js";

/** What the scripted round 1 does: how long it takes (fake clock), and the hosts it gave up on first. */
let round1 = { tookMs: 0, attempts: undefined as HostAttempt[] | undefined };
/** Every model call the turn made, in order (round 1 calls a tool; any later call answers). */
const calls: CallOpts[] = [];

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
    host: "together",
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
  chat: vi.fn(async (o: CallOpts) => {
    calls.push(o);
    const n = calls.length;
    if (n === 1) {
      // Round 1: the clock moves on by the whole call, the wait on the left host included.
      vi.setSystemTime(Date.now() + round1.tookMs);
      return result(o.model, {
        tool: true,
        ...(round1.attempts
          ? { host: "openrouter", ms: round1.tookMs - 40_000, attempts: round1.attempts }
          : { ms: round1.tookMs }),
      });
    }
    return result(o.model, { content: "Two and two make 4." });
  }),
  chatJSON: vi.fn(async () => ({ data: {}, calls: [] })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import type { Activity } from "../tools.js";
import { memoryTraceStore, startTurnRecord } from "../trace.js";
import { newTurnLedger } from "../ledger.js";

const ON = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" };
const RUN = "11111111-1111-4111-8111-111111111111";
const ROUND = "22222222-2222-4222-8222-222222222222";
const WS = "33333333-3333-4333-8333-333333333333";

/** A host left after 40 s of silence, then 25 s of real work: 65 s in all, against a one-minute research budget. */
const SILENT_40S: HostAttempt = {
  host: "together",
  startedAt: 0,
  ms: 40_000,
  why: "slow",
  error: "together sent no reply in 75 s",
};

const turn = (extra: Partial<Parameters<typeof runAgentTurn>[0]> = {}) => {
  const steps: Activity[] = [];
  return {
    steps,
    run: runAgentTurn({
      agent: MOE,
      question: "What is two and two?",
      depth: "quick",
      budget: { rounds: 3, searches: 1, reads: 1, minutes: 1 },
      today: "2026-10-29",
      onActivity: (a) => steps.push(a),
      ...extra,
    }),
  };
};
const lineIds = (steps: Activity[]) => steps.map((s) => s.line).filter(Boolean);

describe("runAgentTurn — a silent host (R1)", () => {
  beforeEach(() => {
    calls.length = 0;
    round1 = { tookMs: 0, attempts: undefined };
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  it("gives a research round the flat failover wait; the forced write keeps its grown wait", async () => {
    // A slow round with no failover spends the minute: the next call is the forced write.
    round1 = { tookMs: 65_000, attempts: undefined };
    await turn().run;
    expect(calls).toHaveLength(2);
    expect(calls[0]!.toolChoice).toBe("auto");
    expect(calls[0]!.failoverFirstByteMs).toBe(75_000);
    expect(calls[0]!.firstByteMs).toBeUndefined();
    expect(calls[1]!.toolChoice).toBe("none");
    expect(calls[1]!.failoverFirstByteMs).toBeUndefined();
    expect(calls[1]!.firstByteMs).toBeUndefined();
    expect(calls[1]!.maxTokens).toBe(16_000);
  });

  it("a 40 s failover in round 1 leaves the research time as if it had not happened", async () => {
    round1 = { tookMs: 65_000, attempts: [{ ...SILENT_40S, startedAt: Date.now() }] };
    const t = turn();
    const res = await t.run;
    // Round 2 ran as a research round (tools on), not a forced write: 25 s of work is inside the minute.
    expect(calls).toHaveLength(2);
    expect(calls[1]!.toolChoice).toBe("auto");
    expect(res.stats.forcedWrite).toBe(false);
    expect(res.answer).toContain("4");
  });

  it("a slow call that the first host answered still counts", async () => {
    round1 = { tookMs: 65_000, attempts: undefined };
    const t = turn();
    const res = await t.run;
    expect(res.stats.forcedWrite).toBe(true);
    expect(lineIds(t.steps)).toContain("budget.research");
    expect(lineIds(t.steps)).not.toContain("host.slow");
  });

  it("the strip says the service was slow, once, and not that the research budget was reached", async () => {
    round1 = { tookMs: 65_000, attempts: [{ ...SILENT_40S, startedAt: Date.now() }] };
    const t = turn();
    await t.run;
    const slow = t.steps.filter((s) => s.line === "host.slow");
    expect(slow).toHaveLength(1);
    expect(slow[0]!.kind).toBe("note");
    expect(slow[0]!.text).toBe("The model service was slow, so Moe switched to its backup.");
    expect(lineIds(t.steps)).not.toContain("budget.research");
  });

  it("says it once a turn: a correction pass that fails over too, on the turn's ledger, says nothing more", async () => {
    const ledger = newTurnLedger();
    round1 = { tookMs: 65_000, attempts: [{ ...SILENT_40S, startedAt: Date.now() }] };
    const first = turn({ ledger });
    await first.run;
    calls.length = 0;
    const correction = turn({ ledger, pass: "correction" });
    await correction.run;
    expect(lineIds(first.steps).filter((l) => l === "host.slow")).toHaveLength(1);
    expect(lineIds(correction.steps)).not.toContain("host.slow");
    // Another turn (its own ledger) says it again.
    calls.length = 0;
    const next = turn();
    await next.run;
    expect(lineIds(next.steps)).toContain("host.slow");
  });

  it("writes one row for the host given up on (host, why, wait) and one for the host that answered", async () => {
    const store = memoryTraceStore();
    const rec = startTurnRecord({ runId: RUN, roundId: ROUND, workspaceId: WS, store, env: ON });
    const askedAt = Date.now();
    round1 = { tookMs: 65_000, attempts: [{ ...SILENT_40S, startedAt: askedAt }] };
    await turn({ turnRecord: rec }).run;
    await rec.finish({ ok: true });
    const research = store.rows.filter((r) => r.kind === "model" && r.label === "research");
    expect(research.map((r) => r.host)).toEqual(["together", "openrouter", "together"]);
    const [failed, answered] = research;
    expect(failed!.ms).toBe(40_000);
    expect(failed!.usd).toBe(0);
    expect(failed!.tokens).toBeNull();
    expect(failed!.startedAt.getTime()).toBe(askedAt);
    expect(failed!.output).toMatchObject({
      finish: "error",
      hostFailed: { why: "slow", waitedMs: 40_000 },
      reply: { text: null, finish: "error" },
    });
    expect((failed!.output as { reply: { error: string } }).reply.error).toMatch(/no reply/);
    // The failed attempt comes first in the record; the answering host's row is the call's own, with its tokens.
    expect(failed!.seq).toBeLessThan(answered!.seq);
    expect(answered!.tokens).not.toBeNull();
    expect(answered!.usd).toBeGreaterThan(0);
  });
});
