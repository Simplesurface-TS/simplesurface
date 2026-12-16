/**
 * Settlement reconciler (issue #9 remediation).
 *
 * settleUsageForRun only ever processes the CURRENT invocation's events —
 * there has never been a sweep that finds `metered_usage_events` rows stuck
 * `billable=true, status='succeeded', settled_ledger_id IS NULL` and settles
 * them later. That gap has three faces: issue #9's claimFinalize bug (fixed
 * alongside this file — see run-grace.ts), any FUTURE crash/finalize-gap in
 * this same region, and the fact that stale-run-reaper.ts terminalizes a
 * run's status without ever touching its usage events. One sweep, reusing
 * settleUsageForRun's already-idempotent per-run claim, closes all three.
 *
 * Historic vs. forward split (CPO amendment to the original design — do NOT
 * remove this split without a fresh ruling): settling an orphaned event
 * debits a real user's balance, possibly going negative, with no warning.
 * For events created before this fix shipped, whether to recover that money
 * or forgive it is a CEO call, not an engineering one. So:
 *   - scope="forward" (created ON/AFTER FORWARD_SWEEP_CUTOFF_ISO): swept
 *     automatically, forever, by the armed cron. This is pure safety-net —
 *     any event in this bucket is EITHER a normal in-flight round the 1h
 *     safety-age floor already excludes, or a genuine crash/finalize-gap
 *     orphan nobody has silently "priced in" as forgiven.
 *   - scope="historic" (created BEFORE the cutoff): NEVER swept by the
 *     armed cron (see server.ts wiring — the scheduled job body hardcodes
 *     scope="forward"). dryRun=true is safe to run any time and is exactly
 *     how issue #9's item 3(b) gets its number. dryRun=false requires an
 *     explicit `mode` ("recover" settles normally; "forgive" writes a
 *     zero-value, auditable ledger row instead of debiting) — both require
 *     a CEO ruling on the dry-run number before ever being invoked for real.
 *
 * Missing-account edge (CPO condition 2): an orphaned event's billing
 * account can be gone (erasure, or any future path that nulls the FK).
 * Skip-and-log, never throw — one bad row must not halt the sweep. Detected
 * BEFORE calling settleUsageForRun (not by relying on its own silent
 * no-account no-op) so it's independently observable in the sweep result
 * and log line, not indistinguishable from "nothing to do".
 *
 * idempotencyKeys trap (CPO condition 1, LOCK-tested in
 * __tests__/settlement-reconciler.test.ts): settleUsageForRun's
 * idempotencyKeys-omitted branch treats "any existing debit on this run" as
 * already-settled and no-ops. Every multi-round run this reconciler exists
 * to fix already HAS a debit (round 1's). This module must never call
 * settleUsageForRun without an explicit idempotencyKeys array sourced from
 * its own sweep query — omitting it would silently no-op on exactly the
 * orphaned rows it's meant to catch.
 */

import { and, eq, gte, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { creditAccounts, creditLedger, meteredUsageEvents } from "../db/schema.js";
import { debitAccountCredits } from "./credits/ledger.js";
import { DEFAULT_CREDIT_VALUE_USD, floorCreditFraction } from "./credits/metered-usage-math.js";
import { settleUsageForRun } from "./credits/metered-usage.js";

/**
 * Conservative cutoff past this fix's expected deploy (2026-07-15). Any
 * event created before this instant is "historic"; on/after is "forward".
 * A few hours of imprecision either direction is harmless — the 1h
 * safety-age floor below means nothing near the boundary is swept anyway,
 * and a slightly-late cutoff just defers a few minutes of forward events
 * into the historic (CEO-ruled) bucket instead of auto-sweeping them, which
 * is the SAFER failure direction. Bump via a small follow-up PR only if
 * deploy actually slips past this timestamp.
 */
export const FORWARD_SWEEP_CUTOFF_ISO = "2026-07-15T23:59:59.999Z";

/** Matches this subsystem's existing Redis TTL convention (run-grace.ts). Comfortably above GRACE_MS (60s default) so a healthy in-flight round is never swept. */
const SETTLE_SAFETY_AGE_MS = 60 * 60 * 1000;

export type ReconcilerScope = "forward" | "historic";
export type ReconcilerMode = "recover" | "forgive";

export interface ReconcileOrphanedUsageOptions {
  scope: ReconcilerScope;
  dryRun: boolean;
  /** Required when scope="historic" and dryRun=false. Ignored otherwise. */
  mode?: ReconcilerMode;
  /**
   * Test-only injection point. Production code must never set this — it
   * always defaults to the real FORWARD_SWEEP_CUTOFF_ISO. Exists so tests can
   * construct forward/historic fixtures deterministically instead of racing
   * real wall-clock time against a fixed cutoff close to "now".
   */
  forwardCutoffIso?: string;
}

export interface ReconcileOrphanedUsageResult {
  dryRun: boolean;
  scope: ReconcilerScope;
  mode: ReconcilerMode | null;
  eligibleRunCount: number;
  eligibleEventCount: number;
  settledRunCount: number;
  forgivenRunCount: number;
  skippedMissingAccountCount: number;
  totalCredits: number;
  totalCustomerCostUsd: number;
}

interface MinimalLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg?: string) => void;
}

interface OrphanedEventRow {
  id: string;
  moeRunId: string | null;
  userId: string | null;
  accountId: string | null;
  idempotencyKey: string;
  customerCostUsd: string;
  providerCostUsd: string;
  creditValueUsd: string;
}

function creditFractionOf(events: OrphanedEventRow[]): number {
  return events.reduce((sum, e) => {
    const cost = Number(e.customerCostUsd);
    if (!Number.isFinite(cost) || cost <= 0) return sum;
    const cv = Math.max(0.000001, Number(e.creditValueUsd) || DEFAULT_CREDIT_VALUE_USD);
    return sum + cost / cv;
  }, 0);
}

/**
 * Floor-and-carry-aware dry-run estimate (2026-09-04, queue item 03).
 *
 * `settleClaimedEvents` (metered-usage.ts) no longer ceils each
 * settlement's fraction in isolation — it adds the account's PERSISTED
 * carried remainder first, then floors once. A dry-run estimate that
 * ignored that remainder would silently diverge from what a real
 * settlement charges (this file's own "dry-run totals are byte-
 * identical to what a real settlement would charge" test exists
 * specifically to catch that class of drift).
 *
 * `simulatedPending` lets the caller correctly estimate MULTIPLE
 * orphaned runs on the SAME account within one dry-run pass, without
 * ever writing to the database: on first sight of an account this reads
 * its live `pendingCreditFraction` once; each subsequent call for that
 * SAME account (map key) reuses and updates the in-memory value,
 * mirroring exactly what sequential live settlements would carry
 * forward — a dry run must not lock or mutate the account row itself.
 */
async function estimateSettlement(
  db: Database,
  accountId: string,
  events: OrphanedEventRow[],
  simulatedPending: Map<string, number>
): Promise<{ credits: number; customerCostUsd: number }> {
  const customerCostUsd = events.reduce((sum, e) => sum + Number(e.customerCostUsd), 0);
  const creditFraction = creditFractionOf(events);
  if (creditFraction <= 0) return { credits: 0, customerCostUsd };

  let pending = simulatedPending.get(accountId);
  if (pending === undefined) {
    const [account] = await db
      .select({ pending: creditAccounts.pendingCreditFraction })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId))
      .limit(1);
    pending = account ? Number(account.pending) || 0 : 0;
  }

  const due = pending + creditFraction;
  const { creditsCharged: credits, remainder } = floorCreditFraction(due);
  simulatedPending.set(accountId, remainder);
  return { credits, customerCostUsd };
}

/**
 * Historic + mode="forgive": mark orphaned events settled WITHOUT debiting —
 * "forgiven" must be a visible ledger fact, never a quietly-flagged row.
 * credits:0 is a safe no-op read of the account's current balance
 * (debitAccountCredits already treats credits<=0 as "report balance, don't
 * mutate" — ledger.ts:157-159 — so balanceAfter is accurate with no bespoke
 * balance lookup).
 */
async function forgiveOrphanedEvents(
  db: Database,
  runId: string,
  events: OrphanedEventRow[],
  accountId: string
): Promise<{ customerCostUsd: number }> {
  return db.transaction(async (tx) => {
    const providerCostUsd = events.reduce((sum, e) => sum + Number(e.providerCostUsd), 0);
    const customerCostUsd = events.reduce((sum, e) => sum + Number(e.customerCostUsd), 0);
    const { balanceAfter } = await debitAccountCredits(tx as unknown as Database, {
      accountId,
      credits: 0,
    });
    const [ledger] = await tx
      .insert(creditLedger)
      .values({
        accountId,
        kind: "adjustment",
        credits: 0,
        balanceAfter,
        costUsd: providerCostUsd.toFixed(6),
        moeRunId: runId,
        spentByUserId: events.find((e) => e.userId)?.userId ?? null,
        action: "moe_chat_forgiven",
        description: "Historic orphaned usage forgiven (issue #9 remediation, CEO-ruled)",
        metadata: {
          source: "metered_usage_events",
          usageEventIds: events.map((e) => e.id),
          providerCostUsd,
          customerCostUsd,
          forgiven: true,
        },
      })
      .returning({ id: creditLedger.id });
    const ledgerId = ledger!.id;
    await tx
      .update(meteredUsageEvents)
      .set({ settledLedgerId: ledgerId, updatedAt: new Date() })
      .where(
        inArray(
          meteredUsageEvents.id,
          events.map((e) => e.id)
        )
      );
    return { customerCostUsd };
  });
}

export async function reconcileOrphanedUsage(
  db: Database,
  opts: ReconcileOrphanedUsageOptions,
  logger?: MinimalLogger
): Promise<ReconcileOrphanedUsageResult> {
  const { scope, dryRun } = opts;
  const mode = opts.mode ?? null;
  if (scope === "historic" && !dryRun && mode === null) {
    throw new Error(
      "settlement-reconciler: scope=historic non-dry-run requires an explicit mode ('recover' | 'forgive')"
    );
  }

  const safetyAgeCutoff = new Date(Date.now() - SETTLE_SAFETY_AGE_MS);
  const forwardCutoff = new Date(opts.forwardCutoffIso ?? FORWARD_SWEEP_CUTOFF_ISO);
  const scopePredicate =
    scope === "forward"
      ? gte(meteredUsageEvents.createdAt, forwardCutoff)
      : lt(meteredUsageEvents.createdAt, forwardCutoff);

  const orphaned: OrphanedEventRow[] = await db
    .select({
      id: meteredUsageEvents.id,
      moeRunId: meteredUsageEvents.moeRunId,
      userId: meteredUsageEvents.userId,
      accountId: meteredUsageEvents.accountId,
      idempotencyKey: meteredUsageEvents.idempotencyKey,
      customerCostUsd: meteredUsageEvents.customerCostUsd,
      providerCostUsd: meteredUsageEvents.providerCostUsd,
      creditValueUsd: meteredUsageEvents.creditValueUsd,
    })
    .from(meteredUsageEvents)
    .where(
      and(
        eq(meteredUsageEvents.billable, true),
        eq(meteredUsageEvents.status, "succeeded"),
        isNull(meteredUsageEvents.settledLedgerId),
        lt(meteredUsageEvents.createdAt, safetyAgeCutoff),
        scopePredicate,
        // settleUsageForRun is moe-run-scoped; a non-Moe metered event (e.g.
        // the standalone Document AI path) with no moe_run_id can't be
        // claimed this way and is out of scope for this sweep.
        isNotNull(meteredUsageEvents.moeRunId)
      )
    );

  const byRun = new Map<string, OrphanedEventRow[]>();
  for (const ev of orphaned) {
    const key = ev.moeRunId as string;
    const list = byRun.get(key);
    if (list) list.push(ev);
    else byRun.set(key, [ev]);
  }

  let settledRunCount = 0;
  let forgivenRunCount = 0;
  let skippedMissingAccountCount = 0;
  let totalCredits = 0;
  let totalCustomerCostUsd = 0;
  // Dry-run-only in-memory carry simulation — see estimateSettlement's
  // doc comment. Never read or written by the live (non-dry-run) branch,
  // which gets its remainder from the real, locked account row instead.
  const simulatedPending = new Map<string, number>();

  for (const [runId, events] of byRun) {
    const accountId = events.find((e) => e.accountId)?.accountId ?? null;
    if (!accountId) {
      skippedMissingAccountCount += 1;
      logger?.warn?.(
        {
          event: "settlement_reconciler_skip",
          runId,
          reason: "missing_account",
          eventCount: events.length,
        },
        "settlement reconciler: skipping orphaned events with no billing account"
      );
      continue;
    }

    if (dryRun) {
      const estimate = await estimateSettlement(db, accountId, events, simulatedPending);
      totalCustomerCostUsd += estimate.customerCostUsd;
      // Only count as "would settle" when it would actually charge
      // something — matches the live branch below exactly (`creditsCharged
      // > 0`), which floor-and-carry can now legitimately leave at zero
      // for a run whose fraction (even after the carried remainder) still
      // doesn't cross a whole credit. Ceil-once never had this asymmetry
      // to guard: ceil(x) for any x>0 is always >= 1, so every eligible
      // run always counted as settled in both branches before.
      if (estimate.credits > 0) {
        settledRunCount += 1;
        totalCredits += estimate.credits;
      }
      continue;
    }

    if (scope === "historic" && mode === "forgive") {
      const result = await forgiveOrphanedEvents(db, runId, events, accountId);
      forgivenRunCount += 1;
      totalCustomerCostUsd += result.customerCostUsd;
      continue;
    }

    // "forward" always lands here (recover), as does "historic" + mode="recover".
    const userId = events.find((e) => e.userId)?.userId ?? null;
    const settled = await settleUsageForRun(db, {
      moeRunId: runId,
      // settleUsageForRun's `userId` arg is not read internally (RLS scoping
      // happens at the caller via withRLS on the live orchestrator path; this
      // sweep runs on adminDb, cross-tenant, by design — see routes/internal/
      // settle-orphaned-usage.ts). Passed through for audit-trail clarity.
      userId: userId ?? "",
      // MUST be explicit — see the idempotencyKeys trap note at the top of
      // this file. Never call settleUsageForRun for a sweep without this.
      idempotencyKeys: events.map((e) => e.idempotencyKey),
      action: "moe_chat",
      description:
        scope === "forward"
          ? "Settlement reconciler — recovered orphaned usage (crash/finalize-gap safety net)"
          : "Settlement reconciler — recovered historic orphaned usage (issue #9 remediation, CEO-ruled)",
    });
    if (!settled.alreadySettled && settled.creditsCharged > 0) {
      settledRunCount += 1;
      totalCredits += settled.creditsCharged;
      totalCustomerCostUsd += settled.customerCostUsd;
    }
  }

  const result: ReconcileOrphanedUsageResult = {
    dryRun,
    scope,
    mode,
    eligibleRunCount: byRun.size,
    eligibleEventCount: orphaned.length,
    settledRunCount,
    forgivenRunCount,
    skippedMissingAccountCount,
    totalCredits: Math.round(totalCredits * 1e6) / 1e6,
    totalCustomerCostUsd: Math.round(totalCustomerCostUsd * 1e6) / 1e6,
  };

  if (dryRun) {
    // A dry run settles nothing, but a sweep that FOUND eligible orphaned
    // events and produced no log line is exactly the "logged but not
    // observable" gap this reconciler exists to avoid elsewhere — this is
    // also how issue #9's historic dollar figure got quantified, and that
    // path had zero log trail behind it.
    if (result.eligibleRunCount > 0 || result.skippedMissingAccountCount > 0) {
      logger?.info?.(
        {
          event: "settlement_reconciler_dry_run",
          scope,
          eligibleRunCount: result.eligibleRunCount,
          eligibleEventCount: result.eligibleEventCount,
          skippedMissingAccountCount: result.skippedMissingAccountCount,
          totalCredits: result.totalCredits,
          totalCustomerCostUsd: result.totalCustomerCostUsd,
        },
        "settlement reconciler: dry run found orphaned usage events"
      );
    }
  } else if (settledRunCount > 0 || forgivenRunCount > 0) {
    logger?.warn?.(
      {
        event: "settlement_reconciler_swept",
        scope,
        mode,
        settledRunCount: result.settledRunCount,
        forgivenRunCount: result.forgivenRunCount,
        skippedMissingAccountCount: result.skippedMissingAccountCount,
        totalCredits: result.totalCredits,
        totalCustomerCostUsd: result.totalCustomerCostUsd,
      },
      "settlement reconciler: swept orphaned usage events"
    );
  }

  return result;
}
