/**
 * The read-time half of the 30-day share idle clock (F1, 2026-09-02).
 * The sweep's SQL twin is covered by `sweep.test.ts` (DB-gated); this
 * pins the predicate itself, which is what the public reader path runs
 * on every request.
 */
import { describe, expect, it } from "vitest";
import { SHARE_IDLE_EXPIRY_DAYS, isShareIdleExpired } from "../expiry.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-09-02T12:00:00.000Z");

function ago(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

describe("isShareIdleExpired", () => {
  it("keeps the window at 30 days", () => {
    expect(SHARE_IDLE_EXPIRY_DAYS).toBe(30);
  });

  it("expires a never-viewed share created outside the window", () => {
    expect(isShareIdleExpired({ lastViewedAt: null, createdAt: ago(31) }, NOW)).toBe(true);
  });

  it("keeps a never-viewed share created inside the window", () => {
    expect(isShareIdleExpired({ lastViewedAt: null, createdAt: ago(29) }, NOW)).toBe(false);
  });

  it("runs off last view, not creation — an old but recently-read link survives", () => {
    expect(isShareIdleExpired({ lastViewedAt: ago(1), createdAt: ago(400) }, NOW)).toBe(false);
  });

  it("expires an old link whose last view is also outside the window", () => {
    expect(isShareIdleExpired({ lastViewedAt: ago(45), createdAt: ago(400) }, NOW)).toBe(true);
  });

  it("treats the exact boundary as still live (strictly-less-than, matching the sweep)", () => {
    expect(isShareIdleExpired({ lastViewedAt: ago(30), createdAt: ago(400) }, NOW)).toBe(false);
  });

  it("fails OPEN on an unusable clock rather than throwing on the public path", () => {
    // `created_at` is NOT NULL in the schema, so this is unreachable in
    // production — but this predicate runs unauthenticated, where a
    // throw is a 500 on every request for that link.
    const broken = { lastViewedAt: null, createdAt: undefined as unknown as Date };
    expect(() => isShareIdleExpired(broken, NOW)).not.toThrow();
    expect(isShareIdleExpired(broken, NOW)).toBe(false);
  });
});
