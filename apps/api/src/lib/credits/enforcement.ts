/**
 * Credit enforcement — Phase 2.
 *
 * Decides whether spend is allowed given the owner's balance. The mode is
 * ONE database value, billing_settings.enforcement_mode (key 'default'),
 * read through getBillingPolicy (metered-usage.ts):
 *
 *   off     → never checks
 *   warn    → allows every run, emits a low-balance / insufficient warning
 *   enforce → blocks when the balance can't cover it (with an in-flight
 *             grace buffer). The default since launch blocker 4 (21 Oct
 *             2026): column default and missing-row fallback, and migration
 *             0123 pins the live row; lib/credits/enforcement-check.ts
 *             shouts if it ever reads anything else.
 *
 * The old CREDIT_ENFORCEMENT and METERING_MODE env vars were dead (nothing
 * read them) and are gone from the deploy config.
 *
 * Billing rule (agreed 22 Oct 2026): a running answer finishes even if
 * it takes the balance below zero, and there is no in-run credit stop;
 * the NEXT run is refused once the balance is 0 or below (the chat gate
 * in routes/moe/orchestrator.ts; decideCredit's paths allow the $1 grace,
 * GRACE_CREDITS); a negative balance comes off the next top-up.
 *
 * The decisions are PURE functions (`decideCredit` / `decideSeatCap` /
 * `isTrialExpired`) for exhaustive unit testing;
 * the credit draw is wired at the chat-metering call sites. (The per-skill
 * `checkCreditsForSkill` DB wrapper was removed in PR-DEL alongside the
 * skills system; the USD cost-budget gate was removed in the 2026-07
 * USD-native re-peg — the credit ledger is the single live meter.)
 */
import { eq } from "drizzle-orm";

import type { Database } from "../../db/index.js";
import { users } from "../../db/schema.js";

export type EnforcementMode = "off" | "warn" | "enforce";

/**
 * Pure: is this account UNMETERED (a platform admin / internal account)?
 *
 * Unmetered accounts bypass every spend gate — the cost-meter (balance + trial
 * window) AND the per-user daily token cap — so the team can dogfood and run
 * paid evals without being throttled. Same two-signal admin check as
 * `authz.requireAdmin` (legacy `role==='admin'` OR the boolean `is_admin`),
 * kept pure so it's trivially unit-tested; `isUnmeteredUser` does the read.
 *
 * This realises the per-account override the cost-cap module always anticipated
 * ("disable caps … useful for admin accounts … when auth gains role support").
 */
export function isUnmeteredRole(
  role: string | null | undefined,
  isAdmin: boolean | null | undefined
): boolean {
  return role === "admin" || isAdmin === true;
}

/**
 * DB-backed: is `userId` an unmetered (admin) account? Reads `users` (RLS-free,
 * so any handle is valid). Returns false for unknown users. One indexed
 * primary-key lookup; called once per run on the spend-gate paths.
 */
export async function isUnmeteredUser(db: Database, userId: string): Promise<boolean> {
  const rows = await db
    .select({ role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows.length > 0 && isUnmeteredRole(rows[0]!.role, rows[0]!.isAdmin);
}

/**
 * Below this many credits remaining we nudge the user even when the
 * current run is affordable, so "you're running low" lands before
 * "you're out" — measured in multiples of the current run's cost.
 */
export const LOW_BALANCE_MULTIPLIER = 3;

/**
 * In-flight grace: in enforce mode, allow a run to start if the balance
 * is within this many credits of the requirement. Prevents a user being
 * hard-stopped one credit short mid-session; the debit still records the
 * true (possibly slightly negative) balance.
 */
export const GRACE_CREDITS = 10;

/**
 * Per-stage overage grace (redesign PR-5). A scoping-plan stage runs under a
 * SERVER-computed quote the analyst approved; it may overrun by this bounded
 * grace before it wraps up early and re-quotes the remainder. Tighter than the
 * account-level grace — a stage is a small, quoted unit of work, so the
 * overshoot must stay small (the whole point is predictable, honored quotes).
 */
export const STAGE_OVERAGE_GRACE_CREDITS = 3;

/**
 * Pure decision for the orchestrator's per-round STAGE budget check (redesign
 * PR-5). Unlike a billing gate keyed to the account balance (active only in
 * enforce mode, and never inside a run) — this honors the analyst's
 * APPROVED per-stage quote and applies in every mode (it is a product contract,
 * not a billing enforcement): the card said "est. N credits", so the stage
 * stops starting new rounds once it has consumed that quote plus a small grace,
 * then pauses for a re-quote of the remaining work. `stageAccruedCredits` is
 * the run-so-far estimate (each approval POST runs exactly one stage, so the
 * run accumulator IS the stage accumulator). Checked at round START; the
 * in-flight round always finishes.
 */
export function shouldStopForStageBudget(args: {
  stageQuoteCredits: number;
  stageAccruedCredits: number;
  graceCredits?: number;
}): boolean {
  const grace = args.graceCredits ?? STAGE_OVERAGE_GRACE_CREDITS;
  return args.stageAccruedCredits >= args.stageQuoteCredits + grace;
}

export type CreditDecision = "allow" | "warn_low" | "warn_insufficient" | "warn_seat_cap" | "block";

/**
 * Why a decision blocked/warned, when it isn't a plain balance shortfall.
 * `trial_expired` — a trial account is past its 14-day window (time, not
 * budget); `out_of_budget` — the cost-meter balance is exhausted. Lets the
 * client show "your trial ended, upgrade" vs "you're out of budget".
 */
export type CreditDecisionReason = "trial_expired" | "out_of_budget";

export interface DecideCreditArgs {
  mode: EnforcementMode;
  /** null when the owner has no provisioned account yet. */
  balance: number | null;
  required: number;
}

export interface CreditDecisionResult {
  decision: CreditDecision;
  /** true only for `block` — the run must not start. */
  blocked: boolean;
  balance: number | null;
  required: number;
  mode: EnforcementMode;
  /** Set when the cause isn't a plain credit shortfall (see CreditDecisionReason). */
  reason?: CreditDecisionReason;
}

/**
 * Pure decision. No DB, no env reads — fully unit-testable.
 *
 * - mode `off` or no account yet → always allow (never strand a user on
 *   our own provisioning gap).
 * - balance can't cover the run:
 *     enforce (and beyond the grace buffer) → block;
 *     otherwise → warn_insufficient (allowed).
 * - balance covers it but is within LOW_BALANCE_MULTIPLIER × cost → warn_low.
 * - otherwise → allow.
 */
export function decideCredit(args: DecideCreditArgs): CreditDecisionResult {
  const { mode, balance, required } = args;
  const base = { balance, required, mode } as const;

  if (mode === "off" || balance === null) {
    return { decision: "allow", blocked: false, ...base };
  }

  if (balance < required) {
    if (mode === "enforce" && balance < required - GRACE_CREDITS) {
      return { decision: "block", blocked: true, ...base };
    }
    return { decision: "warn_insufficient", blocked: false, ...base };
  }

  if (balance < required * LOW_BALANCE_MULTIPLIER) {
    return { decision: "warn_low", blocked: false, ...base };
  }

  return { decision: "allow", blocked: false, ...base };
}

/**
 * Pure trial TIME-expiry check: a trial past its 14-day window must stop
 * even with credits left (the chip promises "Nd trial"). Extracted from
 * the deleted cost-budget gate (USD-native re-peg, PR-1) so the credits
 * path can enforce the window — wired at the orchestrator's pre-run gate.
 * Returns false for non-trial plans, missing/invalid timestamps.
 */
export function isTrialExpired(args: {
  plan: string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
  /** Injectable clock for deterministic tests; defaults to now. */
  now?: Date;
}): boolean {
  if (args.plan !== "trial" || args.trialEndsAt == null) return false;
  const endMs =
    args.trialEndsAt instanceof Date
      ? args.trialEndsAt.getTime()
      : new Date(args.trialEndsAt).getTime();
  if (Number.isNaN(endMs)) return false;
  return (args.now ?? new Date()).getTime() > endMs;
}

/**
 * Pure gate decision: should the trial TIME-expiry hard-stop fire?
 *
 * The trial window is a TIME gate for people who never paid us. A top-up
 * moves balances but never flips `plan`/`trialEndsAt`, so an expired trial
 * that BUYS credits still reads `plan='trial'` past its window — and the
 * bare {@link isTrialExpired} check would 402-block them forever even
 * though they just paid. That is the "paid-but-blocked" trap.
 *
 * Fix mechanic (owner-approved): a purchaser is NOT a trial user. Any
 * account that has EVER purchased credits (`hasPurchased`) is exempt from
 * the trial TIME gate — they are still stopped by the balance≤0 gate when
 * the purchased credits run out. This lives at the gate (a purchase-history
 * flag), never by mutating trial dates.
 */
export function shouldBlockForTrialExpiry(args: {
  plan: string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
  /** true once the account has any completed credit purchase (top-up). */
  hasPurchased: boolean;
  /** Injectable clock for deterministic tests; defaults to now. */
  now?: Date;
}): boolean {
  if (args.hasPurchased) return false;
  return isTrialExpired({ plan: args.plan, trialEndsAt: args.trialEndsAt, now: args.now });
}

/**
 * Pure seat-cap decision (org pool). A user's cycle-to-date org spend
 * plus this run must stay within their admin-set cap. No cap → allow.
 * Over cap → block in enforce mode, warn otherwise.
 */
export function decideSeatCap(args: {
  mode: EnforcementMode;
  required: number;
  seatCap: number | null;
  seatSpent: number;
}): { decision: "allow" | "warn_seat_cap" | "block"; blocked: boolean } {
  if (args.mode === "off" || args.seatCap === null) return { decision: "allow", blocked: false };
  if (args.seatSpent + args.required > args.seatCap) {
    return args.mode === "enforce"
      ? { decision: "block", blocked: true }
      : { decision: "warn_seat_cap", blocked: false };
  }
  return { decision: "allow", blocked: false };
}
