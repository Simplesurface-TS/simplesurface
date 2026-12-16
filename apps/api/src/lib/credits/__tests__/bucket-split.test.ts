import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts } from "../../../db/schema.js";
import { debitAccountCredits } from "../ledger.js";
import { grantCredits, resetBundleCredits } from "../provisioning.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Bundle/top-up bucket split (USD-native re-peg, PR-1).
 *
 * Invariant under every write:
 *   balance_credits = bundle_balance_credits + topup_balance_credits
 * Spend order: bundle first, then top-ups; top-ups never driven below 0;
 * grace overdraft lands on bundle; a cycle reset REPLACES the bundle
 * (wiping overdraft) and leaves top-ups untouched.
 */
describe.runIf(RUN)("credit bucket split — debit order, reset semantics", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const accountId = randomUUID();
  const userId = randomUUID();
  const clerkId = `bucket_split_${Math.random().toString(36).slice(2, 10)}`;

  async function readAccount() {
    const [row] = await db
      .select({
        balance: creditAccounts.balanceCredits,
        bundle: creditAccounts.bundleBalanceCredits,
        topup: creditAccounts.topupBalanceCredits,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    return row!;
  }

  function expectSumInvariant(row: { balance: number; bundle: number; topup: number }) {
    expect(row.balance).toBe(row.bundle + row.topup);
  }

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Bucket Split Test', ${clerkId})`;
    // Start: 10 bundle + 0 topup.
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, bundle_balance_credits, topup_balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'individual', 10, 10, 0, 10)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  async function readHasPurchased() {
    const [row] = await db
      .select({ hasPurchased: creditAccounts.hasPurchased })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    return row!.hasPurchased;
  }

  it("a fresh account has not purchased (M1-A flag defaults false)", async () => {
    // Runs before any top-up; the seed doesn't set the column.
    expect(await readHasPurchased()).toBe(false);
  });

  it("a topup grant lands in the topup bucket and flips has_purchased (M1-A)", async () => {
    await grantCredits(db, { accountId, credits: 20, kind: "topup", description: "test pack" });
    const row = await readAccount();
    expect(row).toEqual({ balance: 30, bundle: 10, topup: 20 });
    expectSumInvariant(row);
    // The durable purchase flag the run gate reads to exempt the trial gate.
    expect(await readHasPurchased()).toBe(true);
  });

  it("debit draws bundle FIRST, then spills into topups", async () => {
    // 12 > bundle(10): 10 from bundle, 2 from topup.
    const { balanceAfter } = await debitAccountCredits(db, { accountId, credits: 12 });
    expect(balanceAfter).toBe(18);
    const row = await readAccount();
    expect(row).toEqual({ balance: 18, bundle: 0, topup: 18 });
    expectSumInvariant(row);
  });

  it("overdraft beyond both buckets lands on bundle (topup never below 0)", async () => {
    // balance 18 (0 bundle + 18 topup); debit 21 → topup 0, bundle -3.
    const { balanceAfter } = await debitAccountCredits(db, { accountId, credits: 21 });
    expect(balanceAfter).toBe(-3);
    const row = await readAccount();
    expect(row).toEqual({ balance: -3, bundle: -3, topup: 0 });
    expectSumInvariant(row);
  });

  it("a cycle reset REPLACES the bundle (wiping overdraft) and preserves topups", async () => {
    // Give the account some topups back first so the preserve is visible.
    await grantCredits(db, { accountId, credits: 5, kind: "topup", description: "test pack" });
    let row = await readAccount();
    expect(row).toEqual({ balance: 2, bundle: -3, topup: 5 });

    const { balanceAfter } = await resetBundleCredits(db, { accountId, credits: 120 });
    expect(balanceAfter).toBe(125); // 5 topup + fresh 120 bundle; -3 overdraft wiped
    row = await readAccount();
    expect(row).toEqual({ balance: 125, bundle: 120, topup: 5 });
    expectSumInvariant(row);
  });

  it("a second reset does not accumulate (reset ≠ add)", async () => {
    const { balanceAfter } = await resetBundleCredits(db, { accountId, credits: 120 });
    expect(balanceAfter).toBe(125); // unchanged: 5 topup + 120 bundle
    const row = await readAccount();
    expect(row).toEqual({ balance: 125, bundle: 120, topup: 5 });
  });

  it("a debit against a healed account draws bundle first again", async () => {
    const { balanceAfter } = await debitAccountCredits(db, { accountId, credits: 3 });
    expect(balanceAfter).toBe(122);
    const row = await readAccount();
    expect(row).toEqual({ balance: 122, bundle: 117, topup: 5 });
    expectSumInvariant(row);
  });
});

/**
 * E2 (M3-E) — the admin per-user credit-grant support remedy must behave
 * like a real purchase, not a bundle top-off: it rides the never-expiring
 * topup bucket (survives the next cycle reset) and flips has_purchased
 * (releases the trial TIME gate), exactly like `kind: "topup"`.
 */
describe.runIf(RUN)("credit bucket split — admin_grant lands like a topup", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const accountId = randomUUID();
  const userId = randomUUID();
  const clerkId = `admin_grant_${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Admin Grant Test', ${clerkId})`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, bundle_balance_credits, topup_balance_credits, lifetime_granted_credits, has_purchased)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 0, 0, 0, 0, false)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("an admin_grant lands in the topup bucket, flips has_purchased, and writes its own ledger kind", async () => {
    const { balanceAfter, ledgerId } = await grantCredits(db, {
      accountId,
      credits: 40,
      kind: "admin_grant",
      description: "paid-but-blocked remedy",
      metadata: { grantedByAdminId: "admin-1" },
    });
    expect(balanceAfter).toBe(40);

    const [row] = await db
      .select({
        balance: creditAccounts.balanceCredits,
        bundle: creditAccounts.bundleBalanceCredits,
        topup: creditAccounts.topupBalanceCredits,
        hasPurchased: creditAccounts.hasPurchased,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(row).toEqual({ balance: 40, bundle: 0, topup: 40, hasPurchased: true });

    const [ledgerRow] =
      await migrator`SELECT kind, credits FROM credit_ledger WHERE id = ${ledgerId}`;
    expect(ledgerRow).toMatchObject({ kind: "admin_grant", credits: 40 });
  });
});
