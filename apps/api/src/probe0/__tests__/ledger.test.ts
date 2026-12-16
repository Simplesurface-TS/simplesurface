// Step 3 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 3, §9 "Ledger rules", §7 "Stops").
import { describe, expect, it } from "vitest";
import {
  Ledger,
  RESERVE_EXA_SEARCH_USD,
  RESERVE_EXA_READ_USD_PER_URL,
  reserveModelUsd,
} from "../ledger.js";
import { higherHostPrice } from "../ledger.js";
import { costUsd } from "../../moe-next/models.js";

describe("probe0 ledger: reserve / settle", () => {
  it("reserves, then settles at the actual cost, updating committedUsd", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    const r = ledger.reserve("exa_search", "lap1", "call-1", 0.007);
    expect(r.ok).toBe(true);
    expect(ledger.committedUsd).toBeCloseTo(0.007, 6);
    ledger.settle(r.entry.seq, 0.007);
    expect(ledger.entries[0]!.status).toBe("settled");
    expect(ledger.committedUsd).toBeCloseTo(0.007, 6);
  });

  it("settles a thrown call at its reservation (failed_settled_at_reserve)", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    const r = ledger.reserve("model", "lap1", "call-1", 0.02);
    const entry = ledger.settleAtReserve(r.entry.seq);
    expect(entry.status).toBe("failed_settled_at_reserve");
    expect(entry.actualUsd).toBe(0.02);
    expect(ledger.committedUsd).toBeCloseTo(0.02, 6);
  });

  it("throws settling a seq that was never reserved (or already settled)", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    expect(() => ledger.settle(99, 0.01)).toThrow(/no reserved entry/);
  });

  it("F5e: settle() and settleAtReserve() both stamp settledAt, next to the reservation's own at", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    const r1 = ledger.reserve("exa_search", "lap1", "call-1", 0.007);
    const settled = ledger.settle(r1.entry.seq, 0.007);
    expect(settled.settledAt).toBeDefined();
    expect(new Date(settled.settledAt!).getTime()).toBeGreaterThanOrEqual(
      new Date(settled.at).getTime()
    );

    const r2 = ledger.reserve("model", "lap1", "call-2", 0.02);
    const failed = ledger.settleAtReserve(r2.entry.seq);
    expect(failed.settledAt).toBeDefined();
  });
});

describe("probe0 ledger: a $0.05 cap refuses in order", () => {
  it("accepts calls until the cap would be exceeded, then refuses every call after, in seq order", () => {
    const ledger = new Ledger({ capUsd: 0.05 });
    const results = [0.02, 0.02, 0.02, 0.01, 0.01].map((usd, i) =>
      ledger.reserve("exa_search", "lap1", `call-${i}`, usd)
    );
    // committed after each accepted reservation: 0.02, 0.04, [0.06 > 0.05 refused, stays 0.04],
    // 0.05 (0.04 + 0.01 fits exactly), [0.06 > 0.05 refused again, stays 0.05]. A refused
    // reservation is never committed, so a smaller later request can still fit (call index 3).
    expect(results.map((r) => r.ok)).toEqual([true, true, false, true, false]);
    // Every attempt, accepted or refused, is logged in seq order.
    expect(ledger.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(ledger.entries.map((e) => e.status)).toEqual([
      "reserved",
      "reserved",
      "refused",
      "reserved",
      "refused",
    ]);
    expect(ledger.committedUsd).toBeCloseTo(0.05, 6);
  });

  it("logs a refused entry (this is what run.ts writes into ledger.jsonl, step 9)", () => {
    const ledger = new Ledger({ capUsd: 0.01 });
    const r = ledger.reserve("model", "chase", "call-1", 0.02);
    expect(r.ok).toBe(false);
    expect(r.entry.status).toBe("refused");
    if (r.ok) throw new Error("expected refusal");
    expect(r.reason).toMatch(/cap \$0\.01/);
  });
});

describe("probe0 ledger: run stops (§7)", () => {
  it("stops on wall clock (20 min default), using an injectable clock so no test ever sleeps", () => {
    let now = 1_000_000;
    const ledger = new Ledger({ capUsd: 1.0, now: () => now });
    expect(ledger.checkStop()).toEqual({ stop: false });
    now += 20 * 60 * 1000; // exactly at the limit
    const stop = ledger.checkStop();
    expect(stop.stop).toBe(true);
    if (stop.stop) expect(stop.reason).toBe("wall_clock");
  });

  it("respects a custom wall-clock budget", () => {
    let now = 0;
    const ledger = new Ledger({ capUsd: 1.0, wallClockMs: 5000, now: () => now });
    now = 4999;
    expect(ledger.checkStop()).toEqual({ stop: false });
    now = 5000;
    const stop = ledger.checkStop();
    expect(stop.stop).toBe(true);
  });

  it("stops on 3 provider errors in a row", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    const r1 = ledger.reserve("model", "lap1", "c1", 0.01);
    ledger.settleAtReserve(r1.entry.seq); // error 1
    expect(ledger.checkStop()).toEqual({ stop: false });
    const r2 = ledger.reserve("model", "lap1", "c2", 0.01);
    ledger.settleAtReserve(r2.entry.seq); // error 2
    expect(ledger.checkStop()).toEqual({ stop: false });
    const r3 = ledger.reserve("model", "lap1", "c3", 0.01);
    ledger.settleAtReserve(r3.entry.seq); // error 3 in a row
    const stop = ledger.checkStop();
    expect(stop.stop).toBe(true);
    if (stop.stop) expect(stop.reason).toBe("provider_errors");
  });

  it("a success in between resets the consecutive-error count", () => {
    const ledger = new Ledger({ capUsd: 1.0 });
    const r1 = ledger.reserve("model", "lap1", "c1", 0.01);
    ledger.settleAtReserve(r1.entry.seq);
    const r2 = ledger.reserve("model", "lap1", "c2", 0.01);
    ledger.settleAtReserve(r2.entry.seq);
    const r3 = ledger.reserve("model", "lap1", "c3", 0.01);
    ledger.settle(r3.entry.seq, 0.01); // a success in between
    const r4 = ledger.reserve("model", "lap1", "c4", 0.01);
    ledger.settleAtReserve(r4.entry.seq); // only 1 in a row again
    expect(ledger.checkStop()).toEqual({ stop: false });
  });
});

describe("probe0 ledger: reservations are >= actuals on the dry run", () => {
  // The dry wire (dry/wire.ts, step 4/7) settles Exa calls at exactly $0.007/search and
  // $0.001/read (brief §7), and model calls at ceil(chars/4) input tokens and 300-1500 output
  // tokens (brief §7). The reservation formulas below (§9) are checked against those same dry
  // settle formulas, since run.ts (which would let us measure this on a real dry run) is step 9.
  it("Exa search: reservation equals the dry settle price exactly (both 0.7c)", () => {
    expect(RESERVE_EXA_SEARCH_USD).toBeCloseTo(0.007, 6);
  });

  it("Exa read: reservation (0.3c/URL) exceeds the dry settle price (0.1c/URL) -- the R7 3x buffer", () => {
    const actualPerUrl = 0.001;
    expect(RESERVE_EXA_READ_USD_PER_URL).toBeGreaterThan(actualPerUrl);
    expect(RESERVE_EXA_READ_USD_PER_URL / actualPerUrl).toBeCloseTo(3, 1);
  });

  it("model call (plain chat): reservation exceeds a representative dry-mode actual", () => {
    const chars = 24000; // ~P5 pointer scale (about 8k input tokens' worth of characters)
    const maxTokens = 3000;
    const reserved = reserveModelUsd("deepseek-v4-flash", chars, maxTokens, false);
    const price = higherHostPrice("deepseek-v4-flash");
    const dryActualHigh = costUsd(price, Math.ceil(chars / 4), 0, 1500); // dry wire's own worst case
    expect(reserved).toBeGreaterThanOrEqual(dryActualHigh);
  });

  it("model call (chatJSON, with the repair-retry doubling): reservation exceeds two dry-mode actual calls", () => {
    const chars = 24000;
    const maxTokens = 3000;
    const reserved = reserveModelUsd("deepseek-v4-pro", chars, maxTokens, true);
    const price = higherHostPrice("deepseek-v4-pro");
    const oneDryCallHigh = costUsd(price, Math.ceil(chars / 4), 0, 1500);
    expect(reserved).toBeGreaterThanOrEqual(oneDryCallHigh * 2);
  });
});
