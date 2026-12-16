/**
 * #16 (mitigation C) — per-billing-account concurrent-run cap decision.
 *
 * decideConcurrencyCap is the pure boundary check; getConcurrentRunCap is
 * the env-override resolver (mirrors lib/cost-caps.ts's
 * readCapFromEnv/DEFAULT_DAILY_TOKEN_CAP pattern). countRunningRuns
 * itself is DB-backed and covered by the end-to-end cases in
 * run-credit-ceiling.test.ts (CI db-tests job), not here.
 */

import { afterEach, describe, expect, it } from "vitest";
import { decideConcurrencyCap, getConcurrentRunCap } from "../concurrency-cap.js";

describe("decideConcurrencyCap", () => {
  it("allows a run under the cap", () => {
    expect(decideConcurrencyCap({ runningCount: 2, cap: 3 })).toEqual({
      blocked: false,
      runningCount: 2,
      cap: 3,
    });
  });

  it("blocks a run exactly AT the cap (running >= cap, not just >)", () => {
    // A 4th run against 3 already-running would make 4 — the boundary is
    // "already have `cap` in flight", not "one more would exceed cap+1".
    expect(decideConcurrencyCap({ runningCount: 3, cap: 3 })).toEqual({
      blocked: true,
      runningCount: 3,
      cap: 3,
    });
  });

  it("blocks a run over the cap", () => {
    expect(decideConcurrencyCap({ runningCount: 5, cap: 3 }).blocked).toBe(true);
  });

  it("zero running runs never blocks", () => {
    expect(decideConcurrencyCap({ runningCount: 0, cap: 3 }).blocked).toBe(false);
  });
});

describe("getConcurrentRunCap", () => {
  const savedPersonal = process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL;
  const savedOrg = process.env.MOE_MAX_CONCURRENT_RUNS_ORG;

  afterEach(() => {
    if (savedPersonal === undefined) delete process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL;
    else process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL = savedPersonal;
    if (savedOrg === undefined) delete process.env.MOE_MAX_CONCURRENT_RUNS_ORG;
    else process.env.MOE_MAX_CONCURRENT_RUNS_ORG = savedOrg;
  });

  it("defaults to 3 for personal accounts, 10 for org accounts", () => {
    delete process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL;
    delete process.env.MOE_MAX_CONCURRENT_RUNS_ORG;
    expect(getConcurrentRunCap("user")).toBe(3);
    expect(getConcurrentRunCap("org")).toBe(10);
  });

  it("respects env overrides independently per scope", () => {
    process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL = "5";
    process.env.MOE_MAX_CONCURRENT_RUNS_ORG = "20";
    expect(getConcurrentRunCap("user")).toBe(5);
    expect(getConcurrentRunCap("org")).toBe(20);
  });

  it("falls back to the default on an invalid env value (never NaN, never 0-or-below)", () => {
    process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL = "not-a-number";
    expect(getConcurrentRunCap("user")).toBe(3);
    process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL = "0";
    expect(getConcurrentRunCap("user")).toBe(3);
    process.env.MOE_MAX_CONCURRENT_RUNS_PERSONAL = "-1";
    expect(getConcurrentRunCap("user")).toBe(3);
  });
});
