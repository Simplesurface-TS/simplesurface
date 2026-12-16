import { describe, expect, it } from "vitest";
import { RateLimiter } from "../src/util/rate-limiter.js";

/**
 * A fake clock where sleeping is what advances time. This is the whole point
 * of injecting `now`/`sleep`: pacing is testable as arithmetic instead of by
 * waiting on a real minute to pass.
 */
function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    get time() {
      return t;
    },
  };
}

describe("RateLimiter", () => {
  it("admits up to capacity without sleeping", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ capacity: 3, windowMs: 1000, ...clock });
    const before = clock.time;

    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    expect(clock.time).toBe(before);
    expect(limiter.inFlightWindowCount).toBe(3);
  });

  it("sleeps past the oldest reservation once capacity is reached", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ capacity: 2, windowMs: 1000, ...clock });
    const start = clock.time;

    await limiter.acquire();
    // Stagger the two reservations. Taken at the same instant they also
    // EXPIRE at the same instant, which would empty the window in one step
    // and never exercise the partial-eviction path this test is about.
    await clock.sleep(100);
    await limiter.acquire();
    expect(clock.time).toBe(start + 100);

    // The third waits only for the FIRST reservation to leave the window —
    // not for the whole window to restart — so it wakes 1001ms after the
    // first was taken, and the second is still holding its slot.
    await limiter.acquire();
    expect(clock.time).toBe(start + 1001);
    expect(limiter.inFlightWindowCount).toBe(2);
  });

  it("slides rather than resetting on a fixed boundary", async () => {
    // The failure a fixed window permits: capacity at the end of one bucket
    // plus capacity at the start of the next, i.e. 2x capacity inside a
    // moment. A sliding window must never allow more than `capacity`
    // reservations inside ANY windowMs interval.
    const clock = fakeClock();
    const capacity = 5;
    const windowMs = 1000;
    const limiter = new RateLimiter({ capacity, windowMs, ...clock });

    const stamps: number[] = [];
    for (let i = 0; i < 20; i++) {
      await limiter.acquire();
      stamps.push(clock.time);
    }

    for (const stamp of stamps) {
      const insideWindow = stamps.filter((s) => s > stamp - windowMs && s <= stamp);
      expect(insideWindow.length).toBeLessThanOrEqual(capacity);
    }
  });

  it("frees slots as reservations age out of the window", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ capacity: 2, windowMs: 1000, ...clock });

    await limiter.acquire();
    await limiter.acquire();
    expect(limiter.inFlightWindowCount).toBe(2);

    await clock.sleep(1500);
    expect(limiter.inFlightWindowCount).toBe(0);
  });

  it("rejects nonsense configuration rather than silently not limiting", () => {
    expect(() => new RateLimiter({ capacity: 0, windowMs: 1000 })).toThrow(/capacity/);
    expect(() => new RateLimiter({ capacity: 1, windowMs: 0 })).toThrow(/windowMs/);
  });
});
