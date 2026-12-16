/**
 * Credit ledger data-access — Phase 1 (migration 0051).
 *
 * The debit the skill runtime calls at the COMPLETED settle point. It
 * runs INSIDE the run's `withRLS` transaction (the `tx` handle passed
 * in), so the balance decrement + ledger insert are atomic with
 * `finalizeSkillRunCompleted` — a crash can never leave one without the
 * other. Because it only fires on completion, refused/errored/aborted
 * runs are never charged (fixes the ~7% of spend previously billed on
 * refusals).
 *
 * Phase 1 is OBSERVATIONAL: debits are recorded but never block a run
 * (enforcement lands in Phase 2). Grants / top-ups / provisioning are
 * privileged writes — see ./provisioning.ts. Under RLS (migration 0051)
 * the runtime can only ever write 'debit'/'refund' rows for its own
 * account.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditAccounts } from "../../db/schema.js";
import { consumeBundleGrants, sweepExpiredBundleGrants } from "./bundle-grants.js";

export interface BillingAccount {
  accountId: string;
  ownerType: "user" | "org";
}

/**
 * Resolve the billing account for a run. Phase 5 — prefer the ORG pool
 * when the user's active org has an `org`-plan credit account; otherwise
 * the user's personal account. Returns null if neither exists yet
 * (pre-provisioning → the debit is skipped + logged).
 */
export async function resolveBillingAccountId(
  tx: Database,
  args: { userId: string; orgId: string | null }
): Promise<BillingAccount | null> {
  if (args.orgId) {
    const orgRows = await tx
      .select({ id: creditAccounts.id, plan: creditAccounts.plan })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, args.orgId)))
      .limit(1);
    if (orgRows[0] && orgRows[0].plan === "org") {
      return { accountId: orgRows[0].id, ownerType: "org" };
    }
  }
  const userRows = await tx
    .select({ id: creditAccounts.id })
    .from(creditAccounts)
    .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, args.userId)))
    .limit(1);
  return userRows[0] ? { accountId: userRows[0].id, ownerType: "user" } : null;
}

/** Credit balance for a specific account id (null if not found). */
export async function getAccountBalance(tx: Database, accountId: string): Promise<number | null> {
  const rows = await tx
    .select({ balance: creditAccounts.balanceCredits })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .limit(1);
  return rows[0]?.balance ?? null;
}

/**
 * Gate state for a specific account: balance + plan + trial window +
 * whether the account has EVER purchased credits, read in ONE indexed PK
 * lookup. The moe run-gate needs all of these at once — the balance≤0
 * block, the trial TIME-expiry hard-stop (`isTrialExpired`), AND the
 * purchaser carve-out.
 *
 * `hasPurchased` is the denormalized flag on the account (migration 0097),
 * set true on the first successful top-up (grantCredits, BYPASSRLS). It
 * lives on `credit_accounts` — not read live from the ledger — because
 * this gate runs under RLS and the runtime role never reads credit_ledger
 * under RLS anywhere (every ledger read goes through the BYPASSRLS
 * adminDb). This row is already read every run, so the flag is free here.
 *
 * Why the gate needs it: a top-up moves balances but never touches
 * `plan`/`trialEndsAt`, so an expired trial that BUYS credits still has
 * `plan='trial'` past its window and would be hard-stopped by the trial
 * gate forever — we'd take the money and deliver nothing. A purchaser is
 * not a trial user; the trial TIME gate must not fire for them (they are
 * still stopped by the balance≤0 gate when the purchased credits run out).
 *
 * Returns null if the account isn't found.
 *
 * Sweeps expired carry-over bundle grants (Sprint M5) BEFORE reading the
 * balance — without this, an account whose carried-over credits expired
 * since its last spend would show a stale-positive balance here and the
 * gate would wrongly allow a run it can't actually afford. A no-op
 * (single indexed SELECT, zero rows) for every account with no
 * bundle_credit_grants rows — i.e. every trial/free/non-subscriber.
 */
export async function getAccountGateState(
  tx: Database,
  accountId: string
): Promise<{
  balanceCredits: number;
  plan: string;
  trialEndsAt: Date | null;
  hasPurchased: boolean;
} | null> {
  await sweepExpiredBundleGrants(tx, accountId);
  const rows = await tx
    .select({
      balanceCredits: creditAccounts.balanceCredits,
      plan: creditAccounts.plan,
      trialEndsAt: creditAccounts.trialEndsAt,
      hasPurchased: creditAccounts.hasPurchased,
    })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Bucket-aware credit debit — the ONE place account balances are reduced
 * (USD-native re-peg, PR-1). Called inside the settlement transaction by
 * `settleUsageForRun` / `recordAndSettleStandaloneUsage`.
 *
 * Two buckets back the single displayed balance (LOCKED 2026-07-03):
 *   bundle — the monthly plan allowance; RESETS each paid cycle.
 *   topup  — purchased packs; NEVER expire.
 * Spend order is bundle first, then top-ups. Invariant maintained by
 * every write: balance_credits = bundle_balance_credits + topup_balance_credits.
 *
 * Overdraft (the in-loop grace lets a run exceed the balance by a few
 * credits) lands on the BUNDLE bucket, which may go negative; the topup
 * bucket never goes below 0. The next cycle reset wipes any bundle
 * overdraft (reset replaces, never accumulates), and a later debit that
 * finds a negative bundle draws the whole amount plus the deficit from
 * top-ups first, healing bundle back toward 0 while preserving the sum
 * invariant.
 *
 * Returns the post-debit total balance.
 *
 * Sprint M5: sweeps expired carry-over bundle grants FIRST (so the bundle
 * this debit draws against is never stale-positive), then, if the draw
 * lands on the bundle bucket, attributes that draw to grant row(s) FIFO
 * by expiry (oldest-expiring-first) via consumeBundleGrants — so a later
 * sweep claws back exactly what's still unspent, never double-counting
 * what this debit already consumed. The bundle/topup split arithmetic
 * itself is UNCHANGED (same formula, now computed in JS after a row lock
 * instead of inline SQL, so the drawn bundle amount is available to hand
 * to consumeBundleGrants) — byte-identical behavior for every account
 * with no bundle_credit_grants rows (i.e. every account today, and every
 * trial/free/non-subscriber account going forward).
 */
export async function debitAccountCredits(
  tx: Database,
  args: { accountId: string; credits: number }
): Promise<{ balanceAfter: number }> {
  const credits = Math.floor(args.credits);
  if (!Number.isFinite(credits) || credits <= 0) {
    const balance = await getAccountBalance(tx, args.accountId);
    return { balanceAfter: balance ?? 0 };
  }

  await sweepExpiredBundleGrants(tx, args.accountId);

  const [locked] = await tx
    .select({
      balance: creditAccounts.balanceCredits,
      bundle: creditAccounts.bundleBalanceCredits,
      topup: creditAccounts.topupBalanceCredits,
    })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, args.accountId))
    .for("update");

  if (!locked) {
    throw new Error(`credit_account_not_found:${args.accountId}`);
  }

  // topup_draw = LEAST(GREATEST(credits - bundle, 0), GREATEST(topup, 0));
  // bundle absorbs the remainder (and any overdraft). Same formula as
  // before this change, just evaluated in JS against the locked row.
  const topupDraw = Math.min(Math.max(credits - locked.bundle, 0), Math.max(locked.topup, 0));
  const bundleDraw = credits - topupDraw;

  const [updated] = await tx
    .update(creditAccounts)
    .set({
      balanceCredits: locked.balance - credits,
      lifetimeSpentCredits: sql`${creditAccounts.lifetimeSpentCredits} + ${credits}`,
      topupBalanceCredits: locked.topup - topupDraw,
      bundleBalanceCredits: locked.bundle - bundleDraw,
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.id, args.accountId))
    .returning({ balanceAfter: creditAccounts.balanceCredits });

  if (!updated) {
    throw new Error(`credit_account_not_found:${args.accountId}`);
  }

  if (bundleDraw > 0) {
    await consumeBundleGrants(tx, args.accountId, bundleDraw);
  }

  return { balanceAfter: updated.balanceAfter };
}

/* The per-skill debit (`debitForSkillRun`) was removed in PR-DEL alongside
 * the skills system; the USD cost-meter debit/status readers were removed in
 * the 2026-07 USD-native re-peg (the credit ledger is the single live
 * meter). `debitAccountCredits` above is the sole balance-reducing write. */

/** Current balance for a user's personal account (null if not provisioned). */
export async function getUserBalance(tx: Database, userId: string): Promise<number | null> {
  const rows = await tx
    .select({ balance: creditAccounts.balanceCredits })
    .from(creditAccounts)
    .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
    .limit(1);
  return rows[0]?.balance ?? null;
}
