/**
 * Carry-over bundle grants (Sprint M5 / $-3, migration 0100).
 *
 * Pro + Pro Max unused monthly bundle credits roll for 2 months then
 * lapse; Individual stays 0-month carry (use-it-or-lose-it), matching the
 * pre-existing reset-each-cycle behavior (PRICING LOCKED 2026-07-11, D2).
 *
 * credit_accounts.bundle_balance_credits / balance_credits stay the fast,
 * RLS-readable cached totals every hot-path read/write already used —
 * this module's job is to keep that cache CORRECT as carried-over grants
 * expire, without changing the shape of anything that reads it.
 *
 * Three operations, all designed to be a no-op (zero query results, zero
 * writes) for any account with no bundle_credit_grants rows — i.e. every
 * trial / free / never-subscribed account, and every account today,
 * until the first tier-aware cycle grant lands (subscription.ts). That
 * makes this additive: existing behavior is byte-identical until a real
 * carry-over-tier subscription exists.
 *
 *   sweepExpiredBundleGrants — zero out + claw back any of this account's
 *     grant rows whose expires_at has passed. Called inline at the start
 *     of every debit AND every gate-check (so the balance the gate sees
 *     is never stale-positive), plus a daily cron backstop
 *     (routes/internal/sweep-expired-bundle-grants.ts) for accounts that
 *     never transact — mirrors the already-accepted latency of the
 *     lapse-downgrade reaper (subscription.ts downgradeLapsedSubscriptions).
 *
 *   consumeBundleGrants — FIFO-by-expiry (oldest-expiring-first) decrement
 *     across this account's unexpired grant rows. Called AFTER the
 *     existing bundle/topup split arithmetic in debitAccountCredits, with
 *     the amount actually drawn from the bundle bucket — never changes
 *     WHICH bucket a debit draws from, only which grant row(s) that
 *     bundle draw is attributed to for expiry accounting. If the drawn
 *     amount exceeds what unexpired grants can attribute (e.g. the
 *     existing in-loop grace overdraft), the excess is simply
 *     unattributed — identical to today's overdraft semantics.
 *
 *   grantTierCycleCredits — the tier-aware replacement for
 *     resetBundleCredits on a subscription.charged cycle: sweeps first,
 *     inserts a new grant row (expires_at = granted_at + (carryOverMonths
 *     + 1) months), and ADDS the new grant to the bundle total rather
 *     than replacing it. For 0-month-carry tiers this is behaviorally
 *     equivalent to a replace (the prior cycle's grant will already be
 *     swept — its own expiry is ~1 month out) with a few-hours'
 *     tolerance for early/late webhook delivery; for 2-month-carry tiers
 *     it's the actual rollover.
 */
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { bundleCreditGrants, creditAccounts, creditLedger } from "../../db/schema.js";
import type { PaidTier } from "./tier-registry.js";

/** expires_at = granted_at + (carryOverMonths + 1) months. */
function computeExpiresAt(grantedAt: Date, carryOverMonths: number): Date {
  const expires = new Date(grantedAt.getTime());
  expires.setUTCMonth(expires.getUTCMonth() + carryOverMonths + 1);
  return expires;
}

/**
 * Zero out + claw back any of this account's grant rows whose expiry has
 * already passed, decrementing bundle_balance_credits/balance_credits by
 * the swept total and writing one 'bundle_carryover_lapse' ledger row
 * (only if something was actually swept). Returns the amount swept (0 if
 * nothing was due). Safe under RLS — only ever touches rows owned by the
 * caller's own account (enforced by both the WHERE clause here and the
 * table's RLS policy).
 */
export async function sweepExpiredBundleGrants(tx: Database, accountId: string): Promise<number> {
  const due = await tx
    .select({ id: bundleCreditGrants.id, creditsRemaining: bundleCreditGrants.creditsRemaining })
    .from(bundleCreditGrants)
    .where(
      and(
        eq(bundleCreditGrants.accountId, accountId),
        gt(bundleCreditGrants.creditsRemaining, 0),
        lte(bundleCreditGrants.expiresAt, sql`NOW()`)
      )
    )
    .for("update");

  if (due.length === 0) return 0;

  let swept = 0;
  for (const row of due) {
    swept += row.creditsRemaining;
    await tx
      .update(bundleCreditGrants)
      .set({ creditsRemaining: 0, updatedAt: new Date() })
      .where(eq(bundleCreditGrants.id, row.id));
  }

  const [acct] = await tx
    .update(creditAccounts)
    .set({
      balanceCredits: sql`${creditAccounts.balanceCredits} - ${swept}`,
      bundleBalanceCredits: sql`${creditAccounts.bundleBalanceCredits} - ${swept}`,
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.id, accountId))
    .returning({ balanceAfter: creditAccounts.balanceCredits });

  if (acct) {
    await tx.insert(creditLedger).values({
      accountId,
      kind: "bundle_carryover_lapse",
      credits: -swept,
      balanceAfter: acct.balanceAfter,
      action: "bundle_carryover_lapse",
      description: `${swept} carried-over bundle credits lapsed (carry window expired)`,
    });
  }

  return swept;
}

/**
 * FIFO-by-expiry consumption: decrement `amount` credits off this
 * account's unexpired grant rows, oldest-expiring first. Call AFTER
 * sweepExpiredBundleGrants and AFTER the bundle/topup split arithmetic,
 * with `amount` = however much was actually drawn from the bundle bucket
 * this debit. Any amount beyond what unexpired rows hold is left
 * unattributed (matches the pre-existing overdraft semantics — never
 * throws, never blocks the debit).
 */
export async function consumeBundleGrants(
  tx: Database,
  accountId: string,
  amount: number
): Promise<void> {
  if (amount <= 0) return;

  const rows = await tx
    .select({ id: bundleCreditGrants.id, creditsRemaining: bundleCreditGrants.creditsRemaining })
    .from(bundleCreditGrants)
    .where(
      and(
        eq(bundleCreditGrants.accountId, accountId),
        gt(bundleCreditGrants.creditsRemaining, 0),
        gt(bundleCreditGrants.expiresAt, sql`NOW()`)
      )
    )
    .orderBy(asc(bundleCreditGrants.expiresAt), asc(bundleCreditGrants.grantedAt))
    .for("update");

  let remaining = amount;
  for (const row of rows) {
    if (remaining <= 0) break;
    const take = Math.min(row.creditsRemaining, remaining);
    await tx
      .update(bundleCreditGrants)
      .set({ creditsRemaining: row.creditsRemaining - take, updatedAt: new Date() })
      .where(eq(bundleCreditGrants.id, row.id));
    remaining -= take;
  }
  // Any leftover `remaining` here is unattributed overdraft — identical
  // to today's behavior where a negative bundle isn't tied to a specific
  // grant generation.
}

export interface GrantTierCycleCreditsResult {
  balanceAfter: number;
  ledgerId: string;
  /** Carried-over credits that had already lapsed and were clawed back
   *  as part of this grant's pre-sweep (0 if nothing was due). */
  sweptExpired: number;
}

/**
 * Tier-aware cycle grant: sweeps any already-expired carry-over first
 * (keeps the ledger ordered — lapse before grant), inserts a NEW grant
 * row for this cycle, and ADDS its credits to the bundle total (never
 * replaces — carried-over credits from a still-live prior grant are
 * preserved). Writes a 'cycle_grant' ledger row (the amount granted this
 * cycle, a signed delta — distinct from the legacy 'reset' kind, which
 * recorded the absolute post-reset bundle size). Privileged (BYPASSRLS)
 * handle required — same posture as resetBundleCredits/grantCredits.
 */
export async function grantTierCycleCredits(
  db: Database,
  args: {
    accountId: string;
    tier: PaidTier;
    credits: number;
    carryOverMonths: number;
    metadata?: Record<string, unknown>;
  }
): Promise<GrantTierCycleCreditsResult> {
  const credits = Math.max(0, Math.floor(args.credits));

  return db.transaction(async (tx) => {
    const sweptExpired = await sweepExpiredBundleGrants(tx as unknown as Database, args.accountId);

    const grantedAt = new Date();
    const expiresAt = computeExpiresAt(grantedAt, args.carryOverMonths);
    await tx.insert(bundleCreditGrants).values({
      accountId: args.accountId,
      tier: args.tier,
      creditsGranted: credits,
      creditsRemaining: credits,
      grantedAt,
      expiresAt,
    });

    const [updated] = await tx
      .update(creditAccounts)
      .set({
        balanceCredits: sql`${creditAccounts.balanceCredits} + ${credits}`,
        bundleBalanceCredits: sql`${creditAccounts.bundleBalanceCredits} + ${credits}`,
        lifetimeGrantedCredits: sql`${creditAccounts.lifetimeGrantedCredits} + ${credits}`,
        updatedAt: new Date(),
      })
      .where(eq(creditAccounts.id, args.accountId))
      .returning({ balanceAfter: creditAccounts.balanceCredits });

    if (!updated) {
      throw new Error(`credit_account_not_found:${args.accountId}`);
    }
    const balanceAfter = updated.balanceAfter;

    const [inserted] = await tx
      .insert(creditLedger)
      .values({
        accountId: args.accountId,
        kind: "cycle_grant",
        credits,
        balanceAfter,
        action: "cycle_grant",
        description: `Cycle grant (${args.tier}): ${credits} credits`,
        metadata: {
          tier: args.tier,
          carryOverMonths: args.carryOverMonths,
          ...(args.metadata ?? {}),
        },
      })
      .returning({ id: creditLedger.id });

    return { balanceAfter, ledgerId: inserted!.id, sweptExpired };
  });
}

export interface SweepAllExpiredBundleGrantsResult {
  dryRun: boolean;
  /** Accounts that had at least one expired grant clawed back. */
  accountsSwept: number;
  /** Total credits clawed back across all accounts. */
  creditsClawedBack: number;
}

/**
 * Cron backstop (routes/internal/sweep-expired-bundle-grants.ts) — sweeps
 * EVERY account with an expired, unswept grant, not just one. The inline
 * sweep in debitAccountCredits/getAccountGateState already catches an
 * account the moment it next transacts; this closes the gap for accounts
 * that go quiet (never spend, never trigger a gate-check) so their
 * DISPLAYED balance still reflects reality within a bounded window —
 * mirrors the accepted daily latency of the lapse-downgrade reaper
 * (subscription.ts downgradeLapsedSubscriptions). Requires a BYPASSRLS
 * handle (adminDb): a cron has no `app_current_user_id()` to satisfy the
 * table's RLS policies.
 */
export async function sweepAllExpiredBundleGrants(
  db: Database,
  opts: { dryRun?: boolean } = {}
): Promise<SweepAllExpiredBundleGrantsResult> {
  const dryRun = opts.dryRun ?? false;

  const due = await db
    .selectDistinct({ accountId: bundleCreditGrants.accountId })
    .from(bundleCreditGrants)
    .where(
      and(gt(bundleCreditGrants.creditsRemaining, 0), lte(bundleCreditGrants.expiresAt, sql`NOW()`))
    );

  if (dryRun) {
    return { dryRun: true, accountsSwept: due.length, creditsClawedBack: 0 };
  }

  let accountsSwept = 0;
  let creditsClawedBack = 0;
  for (const { accountId } of due) {
    const swept = await db.transaction((tx) =>
      sweepExpiredBundleGrants(tx as unknown as Database, accountId)
    );
    if (swept > 0) {
      accountsSwept += 1;
      creditsClawedBack += swept;
    }
  }

  return { dryRun: false, accountsSwept, creditsClawedBack };
}
