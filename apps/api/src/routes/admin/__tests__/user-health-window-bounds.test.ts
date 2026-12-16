/**
 * Regression: windowBounds must return ISO STRINGS (or null), never `Date`.
 *
 * The bounds are bound as parameters into a raw `sql` template and cast with
 * `::timestamptz`. Passing a `Date` there makes the driver throw
 *
 *   The "string" argument must be of type string or an instance of Buffer or
 *   ArrayBuffer. Received an instance of Date
 *
 * which surfaced as a blanket 500 / `internal_error` on the admin Users
 * "Activity & user health" panel for EVERY window except `all` (whose bounds
 * are null, so nothing is bound). Shipped in Sprint 4 item C with no test at
 * all; caught by CTPO review reading the Cloud Run error log, not by CI.
 *
 * Postgres parses the ISO string into timestamptz itself, so the `::timestamptz`
 * cast does the work the driver won't.
 */
import { describe, expect, it } from "vitest";
import { windowBounds } from "../user-health.js";

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("windowBounds", () => {
  it.each(["1h", "24h", "7d", "30d"] as const)(
    "%s returns an ISO string `since` (never a Date — the driver rejects Dates)",
    (key) => {
      const { since, until } = windowBounds(key);
      expect(typeof since).toBe("string");
      expect(since).toMatch(ISO_8601);
      expect(since).not.toBeInstanceOf(Date);
      expect(until).toBeNull();
    }
  );

  it("all returns null bounds (nothing is bound, so the panel worked here even when broken)", () => {
    expect(windowBounds("all")).toEqual({ since: null, until: null });
  });

  it("custom returns ISO strings for both bounds", () => {
    const { since, until } = windowBounds(
      "custom",
      "2026-07-01T00:00:00.000Z",
      "2026-07-08T00:00:00.000Z"
    );
    expect(typeof since).toBe("string");
    expect(typeof until).toBe("string");
    expect(since).toMatch(ISO_8601);
    expect(until).toMatch(ISO_8601);
  });

  it("since is earlier than now, and 30d is earlier than 1h (bounds point backwards)", () => {
    const now = Date.now();
    const oneHour = Date.parse(windowBounds("1h").since!);
    const thirtyDays = Date.parse(windowBounds("30d").since!);
    expect(oneHour).toBeLessThanOrEqual(now);
    expect(thirtyDays).toBeLessThan(oneHour);
  });
});
