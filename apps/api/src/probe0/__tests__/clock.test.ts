// F4 (2026-09-25): probe0's own waits run on clock.ts's clock -- real in a live run, virtual in a
// dry run or a replay -- so dry runs and tests never really sleep.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, installClock, restoreRealClock, virtualClock } from "../clock.js";
import { exaReadBatch, exaSearch, RateLimiter } from "../exa.js";
import { installDryWire, uninstallDryWire } from "../dry/wire.js";

afterEach(() => {
  restoreRealClock();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/**
 * "No real wait" is checked by what was scheduled, not by the wall clock (a busy runner is not a sleep): the real
 * clock sleeps through setTimeout, so a run on a virtual clock schedules no timer of `atLeastMs` or more. Returns the
 * count of such timers scheduled since the call.
 */
function realWaits(atLeastMs: number): () => number {
  const timers = vi.spyOn(globalThis, "setTimeout");
  return () => timers.mock.calls.filter(([, ms]) => (ms ?? 0) >= atLeastMs).length;
}

describe("clock.ts", () => {
  it("a virtual clock's sleep returns at once and moves its time forward by exactly the ms slept", async () => {
    const v = virtualClock();
    const before = v.now();
    const waits = realWaits(1);
    await v.sleep(60_000);
    expect(waits()).toBe(0);
    expect(v.slept()).toBe(60_000);
    expect(v.now() - before).toBeGreaterThanOrEqual(60_000);
  });

  it("RateLimiter's default clock follows whichever clock is installed: 11 acquires at 5/s take 2 s of virtual time and no real wait", async () => {
    const v = virtualClock();
    installClock(v);
    const limiter = new RateLimiter(5);
    const waits = realWaits(1);
    for (let i = 0; i < 11; i++) await limiter.acquire();
    expect(waits()).toBe(0);
    expect(v.slept()).toBeGreaterThanOrEqual(1900); // ten 200 ms gaps, computed and taken
  });

  it("Exa's retry backoff waits on the clock: a 503 then a 200 costs 1 s of virtual time, no real wait", async () => {
    const v = virtualClock();
    installClock(v);
    vi.stubEnv("EXA_API_KEY", "k");
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        if (calls === 1) return new Response("overloaded", { status: 503 });
        return new Response(
          JSON.stringify({
            results: [{ url: "https://a/1", text: "t" }],
            statuses: [{ id: "https://a/1", status: "success" }],
          }),
          { status: 200 }
        );
      })
    );
    const waits = realWaits(1);
    const r = await exaReadBatch(["https://a/1"]);
    expect(waits()).toBe(0);
    expect(calls).toBe(2);
    expect(r.results[0]!.ok).toBe(true);
    expect(v.slept()).toBe(1000);
  });

  it("the dry wire installs a virtual clock (a burst of searches through the shared 5/s limiter does not really wait), and uninstall restores the real one", async () => {
    installDryWire();
    try {
      const waits = realWaits(1);
      for (let i = 0; i < 15; i++)
        await exaSearch({ query: "global containerboard demand", highlightQuery: "demand" });
      expect(waits()).toBe(0); // 15 searches at 5/s would really wait 200 ms between each
      const v0 = clock.now();
      await clock.sleep(10_000);
      expect(clock.now() - v0).toBeGreaterThanOrEqual(10_000);
    } finally {
      uninstallDryWire();
    }
    const waits = realWaits(30);
    const t1 = Date.now();
    await clock.sleep(30);
    expect(waits()).toBe(1); // real again: one 30 ms timer
    expect(Date.now() - t1).toBeGreaterThanOrEqual(25); // a lower bound: a busy machine only makes it longer
  });
});
