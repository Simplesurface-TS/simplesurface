/**
 * Credit account provisioning + privileged grants — Phase 1.
 *
 * These are the PRIVILEGED writes (grant / topup / reset / account
 * creation) that the runtime role can NOT perform under RLS (migration
 * 0051). They take the db handle as a parameter and MUST be called with
 * a BYPASSRLS connection (the migrator handle in the backfill script;
 * `adminDb` from an admin route / webhook in later phases). Keeping the
 * handle a parameter means this module never imports `adminDb` directly
 * (so it's safe to call from outside routes/admin without tripping the
 * adminDb ESLint guard).
 */
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditAccounts, creditLedger, users } from "../../db/schema.js";
import { DEFAULT_PLAN, planConfig, type CreditPlanName } from "./burn-table.js";
import { isTrialRefarmBlocked } from "./trial-refarm-guard.js";

const DAY_MS = 86_400_000;

export interface ProvisionResult {
  accountId: string;
  /** false when an account already existed (idempotent no-op). */
  created: boolean;
}

/**
 * Provision a credit account for an owner if one doesn't already exist,
 * seeded with the plan's initial grant (default plan payg → the starting
 * balance, no time window; see burn-table.ts STARTING_BALANCE_CREDITS)
 * and an audit 'grant' ledger row.
 * Idempotent. Privileged (BYPASSRLS) handle required.
 *
 * #24 — trial re-farming guard: for a `user`-owned account, checks
 * whether this owner's email erased an account within the last 14 days
 * (`isTrialRefarmBlocked`) before seeding the initial grant. A hit
 * suppresses the grant only — the account still provisions normally
 * (same plan, same trial window), it just starts at zero credits rather
 * than free-riding a second trial on the same identity. Org accounts
 * have no individual email/identity to check and are never blocked.
 */
export async function provisionAccount(
  db: Database,
  args: { ownerType: "user" | "org"; ownerId: string; plan?: CreditPlanName }
): Promise<ProvisionResult> {
  const plan: CreditPlanName = args.plan ?? DEFAULT_PLAN;

  const existing = await db
    .select({ id: creditAccounts.id })
    .from(creditAccounts)
    .where(
      and(eq(creditAccounts.ownerType, args.ownerType), eq(creditAccounts.ownerId, args.ownerId))
    )
    .limit(1);
  if (existing[0]) return { accountId: existing[0].id, created: false };

  const cfg = planConfig(plan);
  const now = new Date();
  const trialEndsAt = cfg.trialDays > 0 ? new Date(now.getTime() + cfg.trialDays * DAY_MS) : null;

  let refarmBlocked = false;
  if (args.ownerType === "user" && cfg.initialGrant > 0) {
    const ownerRows = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, args.ownerId))
      .limit(1);
    const email = ownerRows[0]?.email;
    if (email) {
      refarmBlocked = await isTrialRefarmBlocked(db, email);
      if (refarmBlocked) {
        console.warn({
          msg: "trial_refarm_grant_suppressed",
          ownerId: args.ownerId,
          plan,
        });
      }
    }
  }
  const initialGrant = refarmBlocked ? 0 : cfg.initialGrant;

  // Customer budgets are credit-based; raw USD provider costs live on
  // metered usage events. The initial (trial) grant is BUNDLE credits —
  // plan allowance that a later cycle reset may replace — never top-up
  // (top-ups are purchased and never expire).
  const [acct] = await db
    .insert(creditAccounts)
    .values({
      ownerType: args.ownerType,
      ownerId: args.ownerId,
      plan,
      balanceCredits: initialGrant,
      bundleBalanceCredits: initialGrant,
      topupBalanceCredits: 0,
      lifetimeGrantedCredits: initialGrant,
      monthlyGrant: cfg.monthlyCredits,
      cycleAnchor: now,
      trialEndsAt,
    })
    .returning({ id: creditAccounts.id });

  const accountId = acct!.id;

  if (initialGrant > 0) {
    await db.insert(creditLedger).values({
      accountId,
      kind: "grant",
      credits: initialGrant,
      balanceAfter: initialGrant,
      action: "provision",
      description: plan === "payg" ? "Starting balance" : `Initial ${plan} grant`,
    });
  }

  return { accountId, created: true };
}

/**
 * RESET an account's monthly BUNDLE to the plan's cycle allowance — the
 * bundle is REPLACED, never accumulated (LOCKED 2026-07-03: use-it-or-
 * lose-it monthly bundles). Purchased top-up credits are untouched; the
 * displayed total becomes topup + the fresh bundle. Any bundle overdraft
 * from the in-loop grace is wiped by the reset (the user paid for a new
 * cycle). Used by the subscription-charged webhook. Privileged
 * (BYPASSRLS) handle required. Writes a 'reset' ledger row carrying the
 * bundle amount.
 */
export async function resetBundleCredits(
  db: Database,
  args: { accountId: string; credits: number; metadata?: Record<string, unknown> }
): Promise<{ balanceAfter: number; ledgerId: string }> {
  const credits = Math.max(0, Math.floor(args.credits));

  const [updated] = await db
    .update(creditAccounts)
    .set({
      // total = topup + new bundle  ⇔  total += (new bundle − old bundle)
      balanceCredits: sql`${creditAccounts.balanceCredits} - ${creditAccounts.bundleBalanceCredits} + ${credits}`,
      bundleBalanceCredits: credits,
      lifetimeGrantedCredits: sql`${creditAccounts.lifetimeGrantedCredits} + ${credits}`,
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.id, args.accountId))
    .returning({ balanceAfter: creditAccounts.balanceCredits });

  if (!updated) {
    throw new Error(`credit_account_not_found:${args.accountId}`);
  }
  const balanceAfter = updated.balanceAfter;

  const [inserted] = await db
    .insert(creditLedger)
    .values({
      accountId: args.accountId,
      kind: "reset",
      credits,
      balanceAfter,
      action: "reset",
      description: `Cycle bundle reset: ${credits} credits`,
      metadata: args.metadata ?? {},
    })
    .returning({ id: creditLedger.id });

  return { balanceAfter, ledgerId: inserted!.id };
}

/**
 * Add (or adjust) credits on an existing account via a privileged
 * entry. Used by RazorPay top-ups, ops corrections, and the per-user
 * admin credit-grant support remedy (M3-E / E2). Privileged (BYPASSRLS)
 * handle required.
 *
 * Bucket routing: `topup` AND `admin_grant` land in the never-expiring
 * top-up bucket; everything else (trial grants, ops adjustments) lands
 * in the bundle bucket (wiped on the next cycle reset). An admin grant
 * is a one-off "make the customer whole" remedy — it must survive the
 * next subscription.charged reset the same way a real purchase would,
 * so it rides the topup bucket, not the bundle, and (like a topup) it
 * also flips `hasPurchased` (M1-A): the support agent using this route
 * is standing in for a purchase that should have gone through (the
 * paid-but-blocked trap is the canonical case), so the trial TIME gate
 * must release exactly as it would for a real top-up. Cycle resets use
 * `resetBundleCredits`, not this.
 */
export async function grantCredits(
  db: Database,
  args: {
    accountId: string;
    credits: number;
    kind?: "grant" | "topup" | "adjustment" | "admin_grant";
    description?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<{ balanceAfter: number; ledgerId: string }> {
  const kind = args.kind ?? "grant";
  const grantedDelta = Math.max(0, args.credits);
  const bucket = kind === "topup" || kind === "admin_grant" ? "topup" : "bundle";

  const [updated] = await db
    .update(creditAccounts)
    .set({
      balanceCredits: sql`${creditAccounts.balanceCredits} + ${args.credits}`,
      ...(bucket === "topup"
        ? {
            topupBalanceCredits: sql`${creditAccounts.topupBalanceCredits} + ${args.credits}`,
            // M1-A / E2 — a real top-up or an admin grant both flip the
            // durable flag the run gate reads to exempt a purchaser from
            // the trial TIME gate. Plain 'grant'/'adjustment' (bundle
            // bucket) are not purchases and don't set it.
            hasPurchased: true,
          }
        : { bundleBalanceCredits: sql`${creditAccounts.bundleBalanceCredits} + ${args.credits}` }),
      lifetimeGrantedCredits: sql`${creditAccounts.lifetimeGrantedCredits} + ${grantedDelta}`,
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.id, args.accountId))
    .returning({ balanceAfter: creditAccounts.balanceCredits });

  const balanceAfter = updated?.balanceAfter ?? 0;

  const [inserted] = await db
    .insert(creditLedger)
    .values({
      accountId: args.accountId,
      kind,
      credits: args.credits,
      balanceAfter,
      action: kind,
      description: args.description ?? "",
      metadata: args.metadata ?? {},
    })
    .returning({ id: creditLedger.id });

  return { balanceAfter, ledgerId: inserted!.id };
}
