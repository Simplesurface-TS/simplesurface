/**
 * Subscription fulfillment - go-live blocker #1.
 *
 * The RazorPay subscription webhook calls these to turn a paid cycle into
 * granted credits + the right plan. All writes are privileged (grant /
 * plan flip) so callers MUST pass a BYPASSRLS handle (adminDb / migrator)
 * - same posture as provisioning.ts + the top-up fulfillment.
 *
 * Account resolution: when we CREATE the subscription
 * (routes/payments/index.ts) we stamp `credit_accounts.razorpay_subscription_id`,
 * so webhooks resolve the account by subscription id. As belt-and-braces
 * for a charge that races ahead of that write, callers may pass
 * `fallbackAccountId` (we set our accountId in the subscription `notes`,
 * which RazorPay echoes back in the webhook payload).
 *
 * Idempotency (cycle grant): RazorPay re-delivers webhooks. Each
 * `subscription.charged` carries a unique payment id; we insert one
 * `payments` row per id (partial unique index `payments_razorpay_payment_id_uidx`,
 * migration 0071) and grant only when the insert is the FIRST for that id.
 * A re-delivery (or concurrent delivery) hits the unique index and no-ops
 * - never a double cycle grant. Mirrors the fast-path-SELECT +
 * unique-violation-catch pattern (ledger.ts).
 */
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import {
  bundleCreditGrants,
  creditAccounts,
  creditLedger,
  payments,
  users,
} from "../../db/schema.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { grantTierCycleCredits } from "./bundle-grants.js";
import { grantCredits } from "./provisioning.js";
import {
  isPaidTier,
  PAID_TIERS,
  resolveTierForRazorpayPlanId,
  TIER_REGISTRY,
  type PaidTier,
} from "./tier-registry.js";

/**
 * Resolve which paid tier a subscription event is for (LOCKED 2026-07-11:
 * individual $8/80cr, pro $20/220cr, promax $84/1050cr — see
 * tier-registry.ts).
 *
 * Order of trust:
 *   1. The RazorPay `plan_id` on the event payload, mapped through the
 *      LEGACY_RAZORPAY_PLAN_TIERS map (authoritative — RazorPay's HMAC
 *      covers it, and the mapping is ours).
 *   2. The account's CURRENT plan when it is already a paid tier (covers
 *      renewals if a payload ever omits plan_id).
 *   3. null — unknown tier; the caller refuses to grant (never guess a
 *      bundle size).
 */
function resolveChargeTier(args: {
  razorpayPlanId?: string | null;
  accountPlan?: string | null;
}): PaidTier | null {
  const byPlanId = resolveTierForRazorpayPlanId(args.razorpayPlanId ?? null);
  if (byPlanId) return byPlanId;
  if (args.accountPlan && isPaidTier(args.accountPlan)) return args.accountPlan;
  return null;
}
/**
 * RazorPay `current_end` is a unix timestamp in SECONDS (or null before
 * the first charge). Convert to a Date, or null when absent/invalid.
 */
function periodEnd(currentEnd: number | null | undefined): Date | null {
  if (typeof currentEnd !== "number" || !Number.isFinite(currentEnd) || currentEnd <= 0) {
    return null;
  }
  return new Date(currentEnd * 1000);
}

interface ResolvedAccount {
  accountId: string;
  ownerType: string;
  ownerId: string;
  /** The account's current plan (tier fallback for renewals). */
  plan: string;
  /** true when matched by razorpay_subscription_id (already bound to THIS
   *  subscription); false when matched only via the notes fallback (not yet
   *  bound - the caller should bind on its write). */
  bound: boolean;
}

async function resolveAccount(
  db: Database,
  args: { subscriptionId: string; fallbackAccountId?: string | null }
): Promise<ResolvedAccount | null> {
  const bySub = await db
    .select({
      id: creditAccounts.id,
      ownerType: creditAccounts.ownerType,
      ownerId: creditAccounts.ownerId,
      plan: creditAccounts.plan,
    })
    .from(creditAccounts)
    .where(eq(creditAccounts.razorpaySubscriptionId, args.subscriptionId))
    .limit(1);
  if (bySub[0]) {
    return {
      accountId: bySub[0].id,
      ownerType: bySub[0].ownerType,
      ownerId: bySub[0].ownerId,
      plan: bySub[0].plan,
      bound: true,
    };
  }
  if (args.fallbackAccountId) {
    const byId = await db
      .select({
        id: creditAccounts.id,
        ownerType: creditAccounts.ownerType,
        ownerId: creditAccounts.ownerId,
        plan: creditAccounts.plan,
        sub: creditAccounts.razorpaySubscriptionId,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, args.fallbackAccountId))
      .limit(1);
    const row = byId[0];
    // CRITICAL (go-live audit M1): only trust the notes-supplied accountId
    // when that account is NOT already bound to a DIFFERENT subscription.
    // `notes` is RazorPay-echoed data; HMAC proves RazorPay sent it, not
    // that it's honest. Without this guard, a second live mandate (e.g. an
    // orphaned double-subscribe) whose notes point at an already-funded
    // account would grant 300 credits/cycle to an account ANOTHER
    // subscription already funds - a recurring double-grant. An account
    // bound to a different sub -> refuse (return null -> no grant).
    if (row && (row.sub === null || row.sub === args.subscriptionId)) {
      return {
        accountId: row.id,
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        plan: row.plan,
        bound: false,
      };
    }
  }
  return null;
}

/**
 * True when `ownerId` is an ERASED user (#22 — an erased user has no
 * billing life). Org-owned accounts can never be a subscription's owner
 * (`recordSubscriptionCharge` refuses non-user owners below; every seat
 * is purchased individually), so this only ever matters for `ownerType
 * === 'user'` and short-circuits otherwise. The `users` row survives
 * erasure as a PII-free tombstone (retained financial records point at
 * it — see lib/erase-user.ts), so this is a plain indexed PK lookup, not
 * a "does the account still exist" check.
 */
async function isOwnerErased(db: Database, ownerType: string, ownerId: string): Promise<boolean> {
  if (ownerType !== "user") return false;
  const rows = await db
    .select({ erasedAt: users.erasedAt })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  return rows[0]?.erasedAt != null;
}

/**
 * `subscription.activated` - the mandate is authorized. Flip the account
 * to the subscription's tier (individual/pro/promax, resolved from the RazorPay
 * plan_id) and bind the subscription id (idempotent: a re-delivery just
 * re-sets the same values). Credits are NOT granted here - that happens
 * on `subscription.charged`, which fires alongside activation for the
 * first cycle and on every renewal. An unresolvable tier keeps the
 * current plan (the charge handler refuses to grant in that case too).
 *
 * `erased: true` (#22) — the resolved account's owner has been erased
 * (lib/erase-user.ts cancels any live mandate BEFORE tombstoning, so
 * reaching this webhook for an erased owner means either a very tight
 * race with erasure-in-flight or a redelivery arriving after the fact).
 * Skips the write entirely: an erased user gets no new plan/tier/status
 * on their retained, de-identified financial record. Distinct from
 * `updated: false, tier: null` (no account at all) so the webhook
 * handler can log the two cases apart.
 */
export async function activateSubscription(
  db: Database,
  args: {
    subscriptionId: string;
    status: string;
    /** RazorPay plan_id from the event payload — resolves the tier. */
    razorpayPlanId?: string | null;
    currentPeriodEnd?: number | null;
    fallbackAccountId?: string | null;
  }
): Promise<{
  updated: boolean;
  tier: PaidTier | null;
  erased?: boolean;
  /** Review M1: a never-paid link for a retired plan; the webhook cancels it. */
  refusedRetiredPlan?: boolean;
}> {
  const account = await resolveAccount(db, args);
  if (!account) return { updated: false, tier: null };
  if (await isOwnerErased(db, account.ownerType, account.ownerId)) {
    return { updated: false, tier: null, erased: true };
  }

  // Review M1: monthly plans are retired. An account that is not ALREADY
  // on a paid tier can only get here through a subscription link minted
  // before the retirement and never paid. Refuse it: no plan flip, status
  // 'cancelled' (the webhook cancels it in RazorPay too). A renewal of an
  // existing subscriber (account already on its tier) is unaffected.
  if (!isPaidTier(account.plan)) {
    await db
      .update(creditAccounts)
      .set({
        razorpaySubscriptionId: args.subscriptionId,
        subscriptionStatus: "cancelled",
        updatedAt: new Date(),
      })
      .where(eq(creditAccounts.id, account.accountId));
    return { updated: false, tier: null, refusedRetiredPlan: true };
  }

  const tier = resolveChargeTier({
    razorpayPlanId: args.razorpayPlanId,
    accountPlan: account.plan,
  });
  const pe = periodEnd(args.currentPeriodEnd);
  await db
    .update(creditAccounts)
    .set({
      ...(tier ? { plan: tier, monthlyGrant: TIER_REGISTRY[tier].monthlyCredits } : {}),
      razorpaySubscriptionId: args.subscriptionId,
      subscriptionStatus: args.status,
      ...(pe ? { subscriptionCurrentPeriodEnd: pe } : {}),
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.id, account.accountId));
  return { updated: true, tier };
}

export type ChargeResult =
  | {
      status: "granted";
      /** The paid tier the cycle was granted for. */
      tier: PaidTier;
      /** Bundle credits the cycle RESET to. */
      credits: number;
      /** Credit balance after the reset (topups + fresh bundle). */
      balanceAfter: number;
    }
  | {
      /** Review M1: paid through a retired-plan link; kept as balance, plan not activated. */
      status: "granted_as_balance";
      credits: number;
      balanceAfter: number;
    }
  | { status: "already_processed" }
  | { status: "no_account" }
  | { status: "unknown_tier" }
  | { status: "account_erased" };

/**
 * `subscription.charged` - a cycle was paid. Idempotently grants the
 * tier's monthly bundle allowance (Sprint M5: tier-aware via
 * grantTierCycleCredits — Individual is 0-month carry, behaviorally the
 * same reset-each-cycle as before; Pro/Pro Max ADD onto any still-live
 * carried-over grant per the 2-month carry window — LOCKED 2026-07-11,
 * D2) and advances the period end. Also flips `hasPurchased` (a paying
 * subscriber is unambiguously a purchaser, same as a top-up). The
 * `payments` row keyed on the RazorPay payment id is the idempotency
 * record. A charge whose tier cannot be resolved grants NOTHING (never
 * guess a bundle size) — it returns `unknown_tier` and the webhook logs
 * it loudly for ops.
 *
 * `account_erased` (#22) — the resolved user has been erased. Grants
 * NOTHING: an erased user has no billing life, full stop, even for a
 * charge RazorPay insists already happened (cancel-first in
 * lib/erase-user.ts should have stopped this charge from ever firing;
 * reaching here means either a tight race with erasure-in-flight or a
 * charge that was already in transit at the moment of cancellation).
 * The money was still taken by RazorPay — this only controls whether we
 * write a grant against a tombstoned account, not whether the charge
 * itself happened. Distinct status so the webhook's existing generic log
 * line (`result: r.status`) surfaces it without a special case.
 */
export async function recordSubscriptionCharge(
  db: Database,
  args: {
    subscriptionId: string;
    paymentId: string;
    amountMinor: number;
    currency: string;
    /** RazorPay plan_id from the event payload — resolves the tier. */
    razorpayPlanId?: string | null;
    currentPeriodEnd?: number | null;
    fallbackAccountId?: string | null;
  }
): Promise<ChargeResult> {
  const account = await resolveAccount(db, args);
  if (!account) return { status: "no_account" };
  // payments.user_id is NOT NULL -> we need a user. Every seat is an
  // individually-purchased user subscription (no team plan).
  if (account.ownerType !== "user") return { status: "no_account" };
  const userId = account.ownerId;
  if (await isOwnerErased(db, account.ownerType, userId)) {
    return { status: "account_erased" };
  }

  const tier = resolveChargeTier({
    razorpayPlanId: args.razorpayPlanId,
    accountPlan: account.plan,
  });
  if (!tier) return { status: "unknown_tier" };

  // Fast path: skip if this exact payment was already recorded (cheap
  // re-delivery guard on top of the unique index that makes it correct
  // under concurrency).
  const existing = await db
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.razorpayPaymentId, args.paymentId))
    .limit(1);
  if (existing[0]) return { status: "already_processed" };

  const tierDef = TIER_REGISTRY[tier];
  const credits = tierDef.monthlyCredits;
  const pe = periodEnd(args.currentPeriodEnd);

  // Review M1: money taken through a retired-plan link (account not on a
  // paid tier) is never lost and never activates the plan. The tier's
  // monthly amount becomes plain balance (top-up bucket, never expires).
  if (!isPaidTier(account.plan)) {
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(payments)
          .values({
            userId,
            accountId: account.accountId,
            kind: "subscription",
            credits,
            amountMinor: args.amountMinor,
            currency: args.currency,
            status: "paid",
            razorpayPaymentId: args.paymentId,
          })
          .returning({ id: payments.id });
        const res = await grantCredits(tx as unknown as Database, {
          accountId: account.accountId,
          credits,
          kind: "topup",
          description: "Payment on a retired monthly plan: kept as balance",
          metadata: {
            razorpaySubscriptionId: args.subscriptionId,
            razorpayPaymentId: args.paymentId,
            retiredTier: tier,
          },
        });
        await tx.update(payments).set({ ledgerId: res.ledgerId }).where(eq(payments.id, row!.id));
        await tx
          .update(creditAccounts)
          .set({
            razorpaySubscriptionId: args.subscriptionId,
            subscriptionStatus: "cancelled",
            updatedAt: new Date(),
          })
          .where(eq(creditAccounts.id, account.accountId));
        return { status: "granted_as_balance" as const, credits, balanceAfter: res.balanceAfter };
      });
    } catch (err) {
      if (isUniqueViolation(err)) return { status: "already_processed" };
      throw err;
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(payments)
        .values({
          userId,
          accountId: account.accountId,
          kind: "subscription",
          credits,
          amountMinor: args.amountMinor,
          currency: args.currency,
          status: "paid",
          razorpayPaymentId: args.paymentId,
        })
        .returning({ id: payments.id });

      const meta = {
        razorpaySubscriptionId: args.subscriptionId,
        razorpayPaymentId: args.paymentId,
        tier,
      };

      // Tier-aware, carry-over-aware grant (Sprint M5) — Individual
      // (carryOverMonths=0) behaves like the old reset; Pro/Pro Max ADD
      // onto any still-live carried-over grant. Idempotent behind the
      // payments-id unique index above.
      const res = await grantTierCycleCredits(tx as unknown as Database, {
        accountId: account.accountId,
        tier,
        credits,
        carryOverMonths: tierDef.carryOverMonths,
        metadata: meta,
      });
      const ledgerId = res.ledgerId;
      const balanceAfter = res.balanceAfter;
      await tx.update(payments).set({ ledgerId }).where(eq(payments.id, row!.id));

      await tx
        .update(creditAccounts)
        .set({
          plan: tier,
          monthlyGrant: credits,
          subscriptionStatus: "active",
          // A paying subscriber is unambiguously a purchaser — same
          // trial-TIME-gate exemption a real top-up grants (M1-A).
          hasPurchased: true,
          // Bind the subscription if we resolved via the notes fallback
          // (charge arrived before /subscribe's bind committed). Now future
          // charges resolve directly by id, and the M1 guard in
          // resolveAccount will reject any OTHER subscription's fallback.
          ...(account.bound ? {} : { razorpaySubscriptionId: args.subscriptionId }),
          ...(pe ? { subscriptionCurrentPeriodEnd: pe } : {}),
          updatedAt: new Date(),
        })
        .where(eq(creditAccounts.id, account.accountId));

      return { status: "granted" as const, tier, credits, balanceAfter };
    });
  } catch (err) {
    // A concurrent delivery beat us to the payment-id unique index - the
    // other one granted, so this is a no-op (never a double grant).
    if (isUniqueViolation(err)) return { status: "already_processed" };
    throw err;
  }
}

/**
 * `subscription.halted` / `cancelled` / `completed` / `pending` - record
 * the lifecycle state. We do NOT strip credits or revert the plan
 * immediately: the user keeps what they paid for until the current period
 * ends. A future reaper (or the next provisioning read) can downgrade an
 * account whose subscription is dead AND whose period has lapsed; until
 * then the status column is the source of truth for the UI.
 */
export async function markSubscriptionStatus(
  db: Database,
  args: {
    subscriptionId: string;
    status: string;
    currentPeriodEnd?: number | null;
    fallbackAccountId?: string | null;
  }
): Promise<{ updated: boolean }> {
  const account = await resolveAccount(db, args);
  if (!account) return { updated: false };
  const pe = periodEnd(args.currentPeriodEnd);
  await db
    .update(creditAccounts)
    .set({
      subscriptionStatus: args.status,
      ...(pe ? { subscriptionCurrentPeriodEnd: pe } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(creditAccounts.id, account.accountId)));
  return { updated: true };
}

/**
 * RazorPay statuses that mean the mandate is DEAD — no further charges
 * will ever land. `pending` (a retry window mid-dunning) is deliberately
 * excluded: RazorPay is still trying to collect, so the subscription
 * isn't lapsed yet.
 */
const TERMINAL_SUBSCRIPTION_STATUSES = ["halted", "cancelled", "completed"] as const;

export interface DowngradeLapsedSubscriptionsResult {
  dryRun: boolean;
  /** Accounts moved to pay as you go this sweep. */
  downgraded: number;
}

/**
 * Lapse-downgrade reaper (M3-E / E1, money recce P1 finding #7 — "no
 * lifecycle exits"). `markSubscriptionStatus` above deliberately does
 * NOT touch plan/credits when a subscription dies: the user keeps what
 * they already paid for until the CURRENT PAID PERIOD ends
 * (`subscriptionCurrentPeriodEnd`). This reaper is what finally closes
 * that window — mirrors the stale-run reaper's cron-backstop shape
 * (lib/stale-run-reaper.ts).
 *
 * Fires when BOTH hold:
 *   1. `subscriptionStatus` is a TERMINAL RazorPay status (halted /
 *      cancelled / completed). By the time RazorPay reports one of
 *      these, it has already exhausted its OWN payment-retry/dunning
 *      window (`pending` is the retry state, excluded above) — so no
 *      additional grace is owed on our side.
 *   2. `subscriptionCurrentPeriodEnd` has passed — the analyst has had
 *      every day they already paid for.
 *
 * On lapse (review H1; decision 7 Oct 2026: "monthly plans run until the
 * end of their paid month, then convert, with the unused budget becoming
 * balance"): `plan` → 'payg', `monthlyGrant` → 0, and any unused
 * BUNDLE credits MOVE to the top-up bucket, so the total balance is
 * unchanged and the money never expires, like any other balance. The
 * account's carry-over grant rows are zeroed in the same transaction, so a
 * later expiry sweep can never take that money back out of the bundle.
 * Nothing is ever wiped, and the account never lands on 'free'.
 * `hasPurchased` is left set.
 *
 * Debt is never forgiven: a bundle already ≤ 0 (a live in-loop grace
 * overdraft) is left exactly as it is; only a positive bundle moves.
 *
 * Idempotent: a converted account's `plan` is 'payg', which the WHERE
 * predicate excludes.
 */
export async function downgradeLapsedSubscriptions(
  db: Database,
  opts: { dryRun?: boolean } = {}
): Promise<DowngradeLapsedSubscriptionsResult> {
  const dryRun = opts.dryRun ?? false;

  const lapsed = and(
    inArray(creditAccounts.plan, [...PAID_TIERS]),
    inArray(creditAccounts.subscriptionStatus, [...TERMINAL_SUBSCRIPTION_STATUSES]),
    lt(creditAccounts.subscriptionCurrentPeriodEnd, sql`NOW()`)
  );

  if (dryRun) {
    const rows = await db.select({ id: creditAccounts.id }).from(creditAccounts).where(lapsed);
    return { dryRun: true, downgraded: rows.length };
  }

  return db.transaction(async (tx) => {
    // FOR UPDATE claims these rows so a concurrent sweep (or a
    // subscription.activated webhook re-subscribing the same account
    // mid-sweep) can't race the plan flip.
    const rows = await tx
      .select({
        id: creditAccounts.id,
        plan: creditAccounts.plan,
        balanceCredits: creditAccounts.balanceCredits,
        bundleBalanceCredits: creditAccounts.bundleBalanceCredits,
        subscriptionStatus: creditAccounts.subscriptionStatus,
        subscriptionCurrentPeriodEnd: creditAccounts.subscriptionCurrentPeriodEnd,
        razorpaySubscriptionId: creditAccounts.razorpaySubscriptionId,
      })
      .from(creditAccounts)
      .where(lapsed)
      .for("update");

    for (const row of rows) {
      const keptBundle = Math.max(0, row.bundleBalanceCredits);
      await tx
        .update(creditAccounts)
        .set({
          plan: "payg",
          monthlyGrant: 0,
          updatedAt: new Date(),
          ...(keptBundle > 0
            ? {
                bundleBalanceCredits: sql`${creditAccounts.bundleBalanceCredits} - ${keptBundle}`,
                topupBalanceCredits: sql`${creditAccounts.topupBalanceCredits} + ${keptBundle}`,
              }
            : {}),
        })
        .where(eq(creditAccounts.id, row.id));

      // The moved budget is now plain balance: no carry-over grant may
      // expire it later.
      await tx
        .update(bundleCreditGrants)
        .set({ creditsRemaining: 0, updatedAt: new Date() })
        .where(eq(bundleCreditGrants.accountId, row.id));

      if (keptBundle > 0) {
        await tx.insert(creditLedger).values({
          accountId: row.id,
          kind: "lapse_downgrade",
          // A move between buckets: the balance does not change.
          credits: 0,
          balanceAfter: row.balanceCredits,
          action: "lapse_to_payg",
          description: "Monthly plan ended: unused budget kept as balance",
          metadata: {
            previousPlan: row.plan,
            movedToBalance: keptBundle,
            subscriptionStatus: row.subscriptionStatus,
            subscriptionCurrentPeriodEnd: row.subscriptionCurrentPeriodEnd,
            razorpaySubscriptionId: row.razorpaySubscriptionId,
          },
        });
      }
    }

    return { dryRun: false, downgraded: rows.length };
  });
}
