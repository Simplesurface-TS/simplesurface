/**
 * Credit ledger — real-DB integration test (migration 0051).
 *
 * Proves the provisioning invariant under the SAME privilege split
 * production uses: provisioning is a privileged (BYPASSRLS / migrator) write
 * that lands a 15-credit trial account + grant row, idempotently. (The trial
 * grant dropped 200 → 15 in the 2026-07 USD-native re-peg; burn-table.ts is
 * the source of truth — trial.initialGrant = 15.)
 *
 * (The per-skill debit path — `debitForSkillRun` — was removed in PR-DEL
 * alongside the skills system; its atomic/idempotent debit tests went with it.
 * Billing is now the per-token USD cost meter.)
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), same as the other
 * RLS integration tests. Skips cleanly when no DB is configured.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { creditAccounts, creditLedger } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";
import { provisionAccount } from "../provisioning.js";
import { STARTING_BALANCE_CREDITS } from "../burn-table.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("credit ledger — provisioning (BYPASSRLS)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const clerkId = `credit_test_${Math.random().toString(36).slice(2, 10)}`;
  let accountId = "";

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Credit Ledger Test', ${clerkId})`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id = ${userId})`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id = ${userId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("provisions a trial account (15 credits) idempotently with a grant row", async () => {
    const first = await provisionAccount(migratorDb, {
      ownerType: "user",
      ownerId: userId,
      plan: "trial",
    });
    expect(first.created).toBe(true);
    accountId = first.accountId;

    const again = await provisionAccount(migratorDb, {
      ownerType: "user",
      ownerId: userId,
      plan: "trial",
    });
    expect(again.created).toBe(false);
    expect(again.accountId).toBe(accountId);

    const [acct] = await migratorDb
      .select()
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(acct.balanceCredits).toBe(15);
    expect(acct.lifetimeGrantedCredits).toBe(15);
    expect(acct.plan).toBe("trial");

    const grants = await migratorDb
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.accountId, accountId), eq(creditLedger.kind, "grant")));
    expect(grants).toHaveLength(1);
    expect(grants[0].credits).toBe(15);
  });

  it("a new account with no plan given is pay as you go: $2 starting balance, no trial clock (#68)", async () => {
    const paygUserId = randomUUID();
    const paygClerkId = `credit_test_${Math.random().toString(36).slice(2, 10)}`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${paygUserId}, ${`${paygClerkId}@test.local`}, 'Payg Test', ${paygClerkId})`;
    try {
      const res = await provisionAccount(migratorDb, { ownerType: "user", ownerId: paygUserId });
      expect(res.created).toBe(true);
      const [acct] = await migratorDb
        .select()
        .from(creditAccounts)
        .where(eq(creditAccounts.id, res.accountId));
      expect(acct.plan).toBe("payg");
      expect(acct.balanceCredits).toBe(STARTING_BALANCE_CREDITS);
      expect(acct.bundleBalanceCredits).toBe(STARTING_BALANCE_CREDITS);
      expect(acct.topupBalanceCredits).toBe(0);
      expect(acct.trialEndsAt).toBeNull();
      expect(acct.hasPurchased).toBe(false);
      const grants = await migratorDb
        .select()
        .from(creditLedger)
        .where(and(eq(creditLedger.accountId, res.accountId), eq(creditLedger.kind, "grant")));
      expect(grants).toHaveLength(1);
      expect(grants[0].credits).toBe(STARTING_BALANCE_CREDITS);
      expect(grants[0].description).toBe("Starting balance");
    } finally {
      await migrator`DELETE FROM credit_ledger WHERE account_id IN
        (SELECT id FROM credit_accounts WHERE owner_id = ${paygUserId})`;
      await migrator`DELETE FROM credit_accounts WHERE owner_id = ${paygUserId}`;
      await migrator`DELETE FROM users WHERE id = ${paygUserId}`;
    }
  });
});
