// The Go-time budget check (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5 "Budget check at Go").
// CEO ruling 2026-09-27 (slice 2, whole reports): $5 a run and $40 a month on staging -- the
// monthly budget is ENGINE_RUNS_BUDGET_USD (the preview trigger's _ENGINE_RUNS_BUDGET_USD), the
// per-run cap a server constant here. The template engine keeps its own $1.00 cap: its CLI refuses
// any cap above $1.50 (probe0/guards.ts HARD_CAP_USD).
//
// 1. Reap stale runs (reap.ts) so a stuck run can't count twice or block the budget forever.
// 2. Charge each run created this (UTC calendar) month at its spent_usd if it ended cleanly
//    (done, stopped or cancelled), and otherwise at its FULL cap — the fail-safe choice for a
//    run that's still in flight, or that failed/was interrupted before reporting a clean spend.
//    Planning counts too (slice 3): what each plan made this month spent on its model calls and
//    quick passes (report_drafts.spent_usd), so clicking around in the composer spends from the
//    same budget as the runs.
// 3. Refuse a new run if that total plus the new run's own cap would exceed the budget.
//
// With only one run active at a time (migration 0112's partial unique index), a race can
// overshoot the budget by at most one cap.
import { gte, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { engineRuns, reportDrafts, type EngineRunRow } from "../db/schema.js";
import { reapStaleRuns } from "./reap.js";

/** A free-form run's own spend ceiling (a whole report's sections are refused before this is
 *  passed, report-run.ts) — a fixed server constant, never read from env. CEO ruling 2026-09-27. */
export const CAP_PER_RUN_USD = 5.0;

/** A template-engine run's ceiling: unchanged at $1.00, under the CLI's own $1.50 hard ceiling
 *  (probe0/guards.ts HARD_CAP_USD), which the job checks separately. */
export const TEMPLATE_CAP_USD = 1.0;

/** The cap a new run of this engine gets at Go. */
export function capForMode(mode: "template" | "free-form"): number {
  return mode === "free-form" ? CAP_PER_RUN_USD : TEMPLATE_CAP_USD;
}

export const DEFAULT_BUDGET_USD = 5;

/** ENGINE_RUNS_BUDGET_USD, defaulting to $5 when unset, empty, or not a finite non-negative
 *  number (a malformed env var must fail closed to the safe default, never open the budget). */
export function budgetLimitUsd(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ENGINE_RUNS_BUDGET_USD;
  if (raw === undefined || raw.trim() === "") return DEFAULT_BUDGET_USD;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_BUDGET_USD;
}

const CLEANLY_ENDED_STATUSES = new Set<EngineRunRow["status"]>(["done", "stopped", "cancelled"]);

/** What one run charges against the monthly budget: its own recorded spend if it ended cleanly,
 *  else its full cap. Numeric columns come back from Postgres as strings via drizzle-orm, hence
 *  the Number() conversions. */
export function chargedUsd(run: Pick<EngineRunRow, "status" | "spentUsd" | "capUsd">): number {
  if (CLEANLY_ENDED_STATUSES.has(run.status as EngineRunRow["status"])) return Number(run.spentUsd);
  return Number(run.capUsd);
}

type BudgetDecision = {
  allowed: boolean;
  spentThisMonthUsd: number;
  budgetUsd: number;
  remainingUsd: number;
};

/** Pure: given this month's runs, its planning spend and the limits, decide whether a new run may
 *  start. Never touches the DB or the clock — callers pass in `runsThisMonth` and `planningUsd`
 *  already scoped to the month. */
export function computeBudgetDecision(
  runsThisMonth: Pick<EngineRunRow, "status" | "spentUsd" | "capUsd">[],
  budgetUsd: number,
  capPerRunUsd: number = CAP_PER_RUN_USD,
  planningUsd: number = 0
): BudgetDecision {
  const spentThisMonthUsd =
    runsThisMonth.reduce((sum, run) => sum + chargedUsd(run), 0) + planningUsd;
  return {
    allowed: spentThisMonthUsd + capPerRunUsd <= budgetUsd,
    spentThisMonthUsd,
    budgetUsd,
    remainingUsd: budgetUsd - spentThisMonthUsd,
  };
}

/** The first instant of the current UTC calendar month. */
export function startOfMonthUtc(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

/** The full Go-time check: reap, load this month's runs and planning spend, decide for a new run
 *  with `capUsd` (0 asks only whether anything is left, as a quick pass does). */
export async function checkBudgetAtGo(
  db: Database,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
  capUsd: number = CAP_PER_RUN_USD
): Promise<BudgetDecision> {
  await reapStaleRuns(db, now);
  const monthStart = startOfMonthUtc(new Date(now()));
  const runsThisMonth = await db
    .select({ status: engineRuns.status, spentUsd: engineRuns.spentUsd, capUsd: engineRuns.capUsd })
    .from(engineRuns)
    .where(gte(engineRuns.createdAt, monthStart));
  const [planning] = await db
    .select({ usd: sql<string>`coalesce(sum(${reportDrafts.spentUsd}), 0)` })
    .from(reportDrafts)
    .where(gte(reportDrafts.createdAt, monthStart));
  return computeBudgetDecision(
    runsThisMonth,
    budgetLimitUsd(env),
    capUsd,
    Number(planning?.usd ?? 0)
  );
}
