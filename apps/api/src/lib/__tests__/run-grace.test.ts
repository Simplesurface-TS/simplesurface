/**
 * run-grace.test.ts — Inc 8.7b.
 *
 * Pins the cross-instance grace coordinator:
 *   - gated: inert no-op / safe defaults when no Redis OR MOE_SSE_RESUME off
 *     (claimFinalize → true so the structural single-producer path is never blocked);
 *   - enabled: watch/cancel SET+GET+DEL, claimFinalize = SET NX (first wins);
 *   - fail-soft: a thrown Redis op yields the SAFE default (presence/cancel
 *     false → never abort a live reconnect on a missed read; claimFinalize
 *     true → never block finalize);
 *   - issue #9: claimFinalize is keyed by (runId, roundId) — two different
 *     rounds of the SAME runId must claim independently, so a stale claim
 *     from round 1 can never block round 2's finalize.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunGrace } from "../run-grace.js";

const FLAG = "MOE_SSE_RESUME";
let prevFlag: string | undefined;

beforeEach(() => {
  prevFlag = process.env[FLAG];
});
afterEach(() => {
  if (prevFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = prevFlag;
  vi.restoreAllMocks();
});

/** Fake ioredis covering set (with EX + NX), get, del + a throw-mode. */
function makeFakeRedis(opts: { throwAll?: boolean } = {}) {
  const store = new Map<string, string>();
  const calls: Array<[string, unknown[]]> = [];
  const guard = () => {
    if (opts.throwAll) throw new Error("redis down");
  };
  const redis = {
    async set(key: string, value: string, ...rest: unknown[]) {
      calls.push(["set", [key, value, ...rest]]);
      guard();
      if (rest.includes("NX") && store.has(key)) return null; // NX: don't overwrite
      store.set(key, value);
      return "OK";
    },
    async get(key: string) {
      calls.push(["get", [key]]);
      guard();
      return store.has(key) ? (store.get(key) as string) : null;
    },
    async del(key: string) {
      calls.push(["del", [key]]);
      guard();
      const had = store.has(key);
      store.delete(key);
      return had ? 1 : 0;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { redis: redis as any, store, calls };
}

describe("createRunGrace — disabled (no redis / flag off)", () => {
  it("is inert with safe defaults; claimFinalize returns true (never blocks finalize)", async () => {
    delete process.env[FLAG];
    const { redis, calls } = makeFakeRedis();
    const g = createRunGrace(redis); // flag off → disabled
    expect(g.enabled).toBe(false);
    await g.markReader("r1", "tok", 10);
    await g.clearReader("r1");
    await g.requestCancel("r1", "round-1");
    expect(await g.isReaderPresent("r1")).toBe(false);
    expect(await g.isCancelled("r1", "round-1")).toBe(false);
    expect(await g.claimFinalize("r1", "round-1")).toBe(true); // <-- never block the structural path
    expect(calls).toHaveLength(0); // never touched redis
  });

  it("is inert when redis is null even with the flag on", async () => {
    process.env[FLAG] = "1";
    const g = createRunGrace(null);
    expect(g.enabled).toBe(false);
    expect(await g.claimFinalize("r1", "round-1")).toBe(true);
    expect(await g.isReaderPresent("r1")).toBe(false);
  });
});

describe("createRunGrace — enabled", () => {
  beforeEach(() => {
    process.env[FLAG] = "1";
  });

  it("markReader/isReaderPresent/clearReader round-trip the watch key", async () => {
    const { redis } = makeFakeRedis();
    const g = createRunGrace(redis);
    expect(await g.isReaderPresent("r1")).toBe(false);
    await g.markReader("r1", "conn-1", 10);
    expect(await g.isReaderPresent("r1")).toBe(true);
    await g.clearReader("r1");
    expect(await g.isReaderPresent("r1")).toBe(false);
  });

  it("requestCancel/isCancelled round-trip the cancel key of one turn", async () => {
    const { redis } = makeFakeRedis();
    const g = createRunGrace(redis);
    expect(await g.isCancelled("r1", "round-1")).toBe(false);
    await g.requestCancel("r1", "round-1");
    expect(await g.isCancelled("r1", "round-1")).toBe(true);
    // The turn sent after the Stop is another round of the same chat: the stopped turn's cancel is not its own, and
    // nothing has to clear it (review of PR #915: clearing let the next turn wipe the stopped turn's cancel).
    expect(await g.isCancelled("r1", "round-2")).toBe(false);
    expect(await g.isCancelled("r1", "round-1")).toBe(true);
  });

  it("claimFinalize: only the FIRST claimant wins (SET NX), scoped per (runId, roundId)", async () => {
    const { redis } = makeFakeRedis();
    const g = createRunGrace(redis);
    expect(await g.claimFinalize("r1", "round-1")).toBe(true); // first wins
    expect(await g.claimFinalize("r1", "round-1")).toBe(false); // second blocked (same round)
    expect(await g.claimFinalize("r2", "round-1")).toBe(true); // different run independent
  });

  it("issue #9: a later round of the SAME runId claims independently of an earlier round", async () => {
    const { redis } = makeFakeRedis();
    const g = createRunGrace(redis);
    // Round 1 claims and finalizes.
    expect(await g.claimFinalize("r1", "round-1")).toBe(true);
    // A stale/duplicate claim attempt for round 1 is still correctly blocked.
    expect(await g.claimFinalize("r1", "round-1")).toBe(false);
    // Round 2 of the SAME conversation (runId "r1") must NOT be blocked by
    // round 1's still-live key — this is the exact #9 regression: a runId-only
    // key silently skipped finalizeRun/settleUsageForRun for every round
    // after the first.
    expect(await g.claimFinalize("r1", "round-2")).toBe(true);
    expect(await g.claimFinalize("r1", "round-3")).toBe(true);
  });

  it("keys are namespaced per run + round + per concern (watch/cancel/final distinct)", async () => {
    const { redis, store } = makeFakeRedis();
    const g = createRunGrace(redis);
    await g.markReader("r1", "c", 10);
    await g.requestCancel("r1", "round-1");
    await g.claimFinalize("r1", "round-1");
    expect([...store.keys()].sort()).toEqual([
      "blitz-sse-cancel:r1:round-1",
      "blitz-sse-final:r1:round-1",
      "blitz-sse-watch:r1",
    ]);
  });

  it("is fail-soft: a thrown Redis op yields the safe default and never throws", async () => {
    const { redis } = makeFakeRedis({ throwAll: true });
    const g = createRunGrace(redis);
    await expect(g.markReader("r1", "c", 10)).resolves.toBeUndefined();
    await expect(g.clearReader("r1")).resolves.toBeUndefined();
    // False: the cancel route then knows this layer did not reach the producer.
    await expect(g.requestCancel("r1", "round-1")).resolves.toBe(false);
    expect(await g.isReaderPresent("r1")).toBe(false); // safe: don't abort on a missed read
    expect(await g.isCancelled("r1", "round-1")).toBe(false); // safe: defer cancel to next poll
    expect(await g.claimFinalize("r1", "round-1")).toBe(true); // fail-open: never block finalize
  });
});
