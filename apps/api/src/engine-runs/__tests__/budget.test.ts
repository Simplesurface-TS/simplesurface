// budget.ts's arithmetic is pure (computeBudgetDecision, chargedUsd, budgetLimitUsd,
// startOfMonthUtc) -- no DB needed. checkBudgetAtGo() itself (the I/O wrapper) is covered by the
// DB-backed suite in engine-runs-db.test.ts (CI Postgres only).
import { describe, expect, it } from "vitest";
import { HARD_CAP_USD } from "../../probe0/guards.js";
import {
  CAP_PER_RUN_USD,
  DEFAULT_BUDGET_USD,
  TEMPLATE_CAP_USD,
  budgetLimitUsd,
  capForMode,
  chargedUsd,
  computeBudgetDecision,
  startOfMonthUtc,
} from "../budget.js";

describe("budgetLimitUsd", () => {
  it("defaults to $5 when ENGINE_RUNS_BUDGET_USD is unset", () => {
    expect(budgetLimitUsd({})).toBe(DEFAULT_BUDGET_USD);
    expect(DEFAULT_BUDGET_USD).toBe(5);
  });

  it("defaults to $5 when the env var is empty or whitespace", () => {
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "" })).toBe(5);
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "   " })).toBe(5);
  });

  it("defaults to $5 when the env var is not a finite non-negative number (fail closed)", () => {
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "not-a-number" })).toBe(5);
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "-3" })).toBe(5);
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "NaN" })).toBe(5);
  });

  it("reads a valid override", () => {
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "10" })).toBe(10);
    expect(budgetLimitUsd({ ENGINE_RUNS_BUDGET_USD: "0" })).toBe(0);
  });
});

describe("chargedUsd", () => {
  it("charges a cleanly-ended run at its recorded spend", () => {
    expect(chargedUsd({ status: "done", spentUsd: "0.385", capUsd: "1.0000" })).toBeCloseTo(0.385);
    expect(chargedUsd({ status: "stopped", spentUsd: "0.12", capUsd: "1.0000" })).toBeCloseTo(0.12);
    expect(chargedUsd({ status: "cancelled", spentUsd: "0.02", capUsd: "1.0000" })).toBeCloseTo(
      0.02
    );
  });

  it("charges the full cap for any other status (fail-safe)", () => {
    expect(chargedUsd({ status: "failed", spentUsd: "0.01", capUsd: "1.0000" })).toBeCloseTo(1.0);
    expect(chargedUsd({ status: "interrupted", spentUsd: "0.5", capUsd: "1.0000" })).toBeCloseTo(
      1.0
    );
    expect(chargedUsd({ status: "running", spentUsd: "0.2", capUsd: "1.0000" })).toBeCloseTo(1.0);
    expect(chargedUsd({ status: "queued", spentUsd: "0", capUsd: "1.0000" })).toBeCloseTo(1.0);
  });
});

describe("computeBudgetDecision", () => {
  it("counts planning spend (model calls and quick passes) in the month", () => {
    const decision = computeBudgetDecision([], 40, CAP_PER_RUN_USD, 36);
    expect(decision.spentThisMonthUsd).toBe(36);
    expect(decision.remainingUsd).toBe(4);
    expect(decision.allowed).toBe(false);
    // A quick pass asks only whether anything is left (cap 0).
    expect(computeBudgetDecision([], 40, 0, 36).allowed).toBe(true);
    expect(computeBudgetDecision([], 40, 0, 40.01).allowed).toBe(false);
  });

  it("allows a run when nothing has been spent this month", () => {
    const decision = computeBudgetDecision([], 5, CAP_PER_RUN_USD);
    expect(decision.allowed).toBe(true);
    expect(decision.spentThisMonthUsd).toBe(0);
    expect(decision.remainingUsd).toBe(5);
  });

  it("allows a run right up to the boundary (spent + cap === budget)", () => {
    const runs = [{ status: "done", spentUsd: "4.00", capUsd: "1.0000" }];
    const decision = computeBudgetDecision(runs, 5, 1.0);
    expect(decision.allowed).toBe(true);
    expect(decision.spentThisMonthUsd).toBeCloseTo(4.0);
  });

  it("refuses once spent + the new run's cap would exceed the budget", () => {
    const runs = [{ status: "done", spentUsd: "4.01", capUsd: "1.0000" }];
    const decision = computeBudgetDecision(runs, 5, 1.0);
    expect(decision.allowed).toBe(false);
  });

  it("sums charges across several runs, mixing clean and fail-safe charges", () => {
    const runs = [
      { status: "done", spentUsd: "0.30", capUsd: "1.0000" },
      { status: "stopped", spentUsd: "0.10", capUsd: "1.0000" },
      { status: "failed", spentUsd: "0.02", capUsd: "1.0000" }, // charged at full cap, not 0.02
    ];
    const decision = computeBudgetDecision(runs, 5, 1.0);
    expect(decision.spentThisMonthUsd).toBeCloseTo(0.3 + 0.1 + 1.0);
    expect(decision.allowed).toBe(true); // 1.4 + 1.0 cap = 2.4 <= 5
  });

  it("a single running/queued run can exhaust the whole $5 budget on its own fail-safe charge plus 4 more caps", () => {
    // 4 runs already charged at their $1 cap (fail-safe) = $4; a 5th run's own $1 cap brings the
    // total to exactly $5 -- still allowed (boundary), matching the scope doc's "$5 ~ 5 capped runs".
    const runs = Array.from({ length: 4 }, () => ({
      status: "running",
      spentUsd: "0",
      capUsd: "1.0000",
    }));
    const decision = computeBudgetDecision(runs, 5, 1.0);
    expect(decision.spentThisMonthUsd).toBeCloseTo(4.0);
    expect(decision.allowed).toBe(true);
  });
});

describe("the per-run caps (CEO ruling 2026-09-27: $5 a run, $40 a month on staging)", () => {
  it("a free-form run may spend $5; a template run keeps $1, under its CLI's $1.50 ceiling", () => {
    expect(CAP_PER_RUN_USD).toBe(5);
    expect(capForMode("free-form")).toBe(5);
    expect(capForMode("template")).toBe(TEMPLATE_CAP_USD);
    expect(TEMPLATE_CAP_USD).toBeLessThanOrEqual(HARD_CAP_USD);
  });

  it("$40 a month allows eight $5 runs, not a ninth while they are all charged at cap", () => {
    const eight = Array.from({ length: 7 }, () => ({
      status: "running",
      spentUsd: "0",
      capUsd: "5.0000",
    }));
    expect(computeBudgetDecision(eight, 40, CAP_PER_RUN_USD).allowed).toBe(true);
    eight.push({ status: "interrupted", spentUsd: "0.3", capUsd: "5.0000" });
    expect(computeBudgetDecision(eight, 40, CAP_PER_RUN_USD).allowed).toBe(false);
  });
});

describe("startOfMonthUtc", () => {
  it("returns midnight UTC on the 1st of the given date's month", () => {
    const start = startOfMonthUtc(new Date("2026-09-25T13:45:00.000Z"));
    expect(start.toISOString()).toBe("2026-09-01T00:00:00.000Z");
  });

  it("handles the first day of the month itself", () => {
    const start = startOfMonthUtc(new Date("2026-01-01T00:00:00.001Z"));
    expect(start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });
});
