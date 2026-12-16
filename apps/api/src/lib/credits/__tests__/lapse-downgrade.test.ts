import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts, creditLedger } from "../../../db/schema.js";
import { downgradeLapsedSubscriptions } from "../subscription.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Lapse reaper (M3-E / E1; review H1: an ended subscription converts to
 * pay as you go and keeps its unused budget). Five accounts exercising
 * every branch of the WHERE predicate + the debt-never-forgiven rule.
 */
describe.runIf(RUN)("downgradeLapsedSubscriptions", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const clerkId = `lapse_${Math.random().toString(36).slice(2, 10)}`;

  // credit_accounts_user_owner_uidx is UNIQUE on owner_id for
  // owner_type='user' — one account per user, so each scenario needs
  // its OWN user row (a single shared userId across 5 accounts would
  // violate the index on the second insert).
  const lapsedUserId = randomUUID();
  const withinPeriodUserId = randomUUID();
  const stillActiveUserId = randomUUID();
  const overdraftUserId = randomUUID();
  const alreadyFreeUserId = randomUUID();

  // lapsed: terminal status + period already ended → DOWNGRADED, bundle
  // credits cleared (leftover positive bundle).
  const lapsedAccount = randomUUID();
  // withinPeriod: terminal status but period end is still in the FUTURE
  // (user already paid through it) → kept on its paid tier.
  const withinPeriodAccount = randomUUID();
  // stillActive: subscription is healthy (non-terminal status) even
  // though its period-end timestamp has passed (e.g. renewal webhook
  // hasn't landed yet) → kept.
  const stillActiveAccount = randomUUID();
  // overdraft: lapsed, but the bundle is already negative (in-loop grace
  // debt) → plan still flips to free, but the overdraft is NEVER cleared
  // (no debt forgiveness).
  const overdraftAccount = randomUUID();
  // alreadyFree: was downgraded by an earlier sweep (plan already
  // 'free') → excluded, proves idempotency structurally (not just via a
  // second run).
  const alreadyFreeAccount = randomUUID();

  async function readAccount(accountId: string) {
    const [row] = await db
      .select({
        plan: creditAccounts.plan,
        monthlyGrant: creditAccounts.monthlyGrant,
        balance: creditAccounts.balanceCredits,
        bundle: creditAccounts.bundleBalanceCredits,
        topup: creditAccounts.topupBalanceCredits,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    return row!;
  }

  async function ledgerRowsFor(accountId: string) {
    return db
      .select({ kind: creditLedger.kind, credits: creditLedger.credits })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, accountId));
  }

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${lapsedUserId}, ${`${clerkId}_lapsed@test.local`}, 'Lapse Downgrade Test — lapsed', ${`${clerkId}_lapsed`}),
      (${withinPeriodUserId}, ${`${clerkId}_within@test.local`}, 'Lapse Downgrade Test — within period', ${`${clerkId}_within`}),
      (${stillActiveUserId}, ${`${clerkId}_active@test.local`}, 'Lapse Downgrade Test — still active', ${`${clerkId}_active`}),
      (${overdraftUserId}, ${`${clerkId}_overdraft@test.local`}, 'Lapse Downgrade Test — overdraft', ${`${clerkId}_overdraft`}),
      (${alreadyFreeUserId}, ${`${clerkId}_free@test.local`}, 'Lapse Downgrade Test — already free', ${`${clerkId}_free`})`;

    const YESTERDAY = `NOW() - interval '1 day'`;
    const TOMORROW = `NOW() + interval '1 day'`;

    await migrator.unsafe(`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, bundle_balance_credits, topup_balance_credits,
       lifetime_granted_credits, monthly_grant, has_purchased, subscription_status, subscription_current_period_end) VALUES
      ('${lapsedAccount}', 'user', '${lapsedUserId}', 'individual', 60, 50, 10, 120, 120, true, 'cancelled', ${YESTERDAY}),
      ('${withinPeriodAccount}', 'user', '${withinPeriodUserId}', 'pro', 340, 340, 0, 340, 340, true, 'halted', ${TOMORROW}),
      ('${stillActiveAccount}', 'user', '${stillActiveUserId}', 'promax', 840, 840, 0, 840, 840, true, 'active', ${YESTERDAY}),
      ('${overdraftAccount}', 'user', '${overdraftUserId}', 'individual', -3, -3, 0, 120, 120, true, 'halted', ${YESTERDAY}),
      ('${alreadyFreeAccount}', 'user', '${alreadyFreeUserId}', 'free', 5, 0, 5, 15, 0, true, 'cancelled', ${YESTERDAY})`);
    // A live carry-over grant on the lapsed account: after conversion it
    // must be zeroed, so a later expiry sweep can't take the kept money back.
    await migrator`INSERT INTO bundle_credit_grants
      (account_id, tier, credits_granted, credits_remaining, expires_at)
      VALUES (${lapsedAccount}, 'individual', 120, 50, NOW() + interval '20 days')`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM bundle_credit_grants WHERE account_id = ${lapsedAccount}`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (${lapsedAccount}, ${withinPeriodAccount}, ${stillActiveAccount}, ${overdraftAccount}, ${alreadyFreeAccount})`;
    await migrator`DELETE FROM credit_accounts WHERE id IN
      (${lapsedAccount}, ${withinPeriodAccount}, ${stillActiveAccount}, ${overdraftAccount}, ${alreadyFreeAccount})`;
    await migrator`DELETE FROM users WHERE id IN
      (${lapsedUserId}, ${withinPeriodUserId}, ${stillActiveUserId}, ${overdraftUserId}, ${alreadyFreeUserId})`;
    await migrator.end();
  });

  it("dry-run counts only the truly lapsed account and mutates nothing", async () => {
    const res = await downgradeLapsedSubscriptions(db, { dryRun: true });
    expect(res.dryRun).toBe(true);
    expect(res.downgraded).toBeGreaterThanOrEqual(1);
    expect((await readAccount(lapsedAccount)).plan).toBe("individual"); // untouched
  });

  it("converts the lapsed account to pay as you go and KEEPS its unused budget as balance (review H1)", async () => {
    const res = await downgradeLapsedSubscriptions(db);
    expect(res.dryRun).toBe(false);
    expect(res.downgraded).toBeGreaterThanOrEqual(1);

    const row = await readAccount(lapsedAccount);
    // Total unchanged (60): the 50 unused budget moved into the bucket that never expires.
    expect(row).toEqual({ plan: "payg", monthlyGrant: 0, balance: 60, bundle: 0, topup: 60 });

    const ledger = await db
      .select({
        kind: creditLedger.kind,
        credits: creditLedger.credits,
        balanceAfter: creditLedger.balanceAfter,
        description: creditLedger.description,
      })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, lapsedAccount));
    expect(ledger).toEqual([
      {
        kind: "lapse_downgrade",
        credits: 0,
        balanceAfter: 60,
        description: "Monthly plan ended: unused budget kept as balance",
      },
    ]);
    expect(ledger[0]!.description).not.toMatch(/credit/i);

    const [grant] = await migrator<{ credits_remaining: number }[]>`
      SELECT credits_remaining FROM bundle_credit_grants WHERE account_id = ${lapsedAccount}`;
    expect(grant!.credits_remaining).toBe(0);
  });

  it("leaves an account within its paid period untouched", async () => {
    const row = await readAccount(withinPeriodAccount);
    expect(row.plan).toBe("pro");
    expect(await ledgerRowsFor(withinPeriodAccount)).toEqual([]);
  });

  it("leaves an account with a healthy (non-terminal) subscription status untouched", async () => {
    const row = await readAccount(stillActiveAccount);
    expect(row.plan).toBe("promax");
    expect(await ledgerRowsFor(stillActiveAccount)).toEqual([]);
  });

  it("converts to pay as you go but NEVER forgives a negative (overdraft) bundle", async () => {
    const row = await readAccount(overdraftAccount);
    expect(row.plan).toBe("payg");
    expect(row.monthlyGrant).toBe(0);
    // Overdraft left exactly as-is — no debt forgiveness via downgrade.
    expect(row.bundle).toBe(-3);
    expect(row.balance).toBe(-3);
    expect(await ledgerRowsFor(overdraftAccount)).toEqual([]);
  });

  it("is idempotent — a second sweep converts nothing further and never lands anyone on free", async () => {
    const res = await downgradeLapsedSubscriptions(db);
    expect(res.downgraded).toBe(0);
    // The already-free seed account was never touched by any sweep.
    const row = await readAccount(alreadyFreeAccount);
    expect(row.plan).toBe("free");
    expect(row.balance).toBe(5);
  });
});
