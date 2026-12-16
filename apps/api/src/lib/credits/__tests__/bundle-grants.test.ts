import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { bundleCreditGrants, creditAccounts, creditLedger } from "../../../db/schema.js";
import { debitAccountCredits, getAccountGateState } from "../ledger.js";
import { grantCredits } from "../provisioning.js";
import { grantTierCycleCredits, sweepExpiredBundleGrants } from "../bundle-grants.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Carry-over bundle grants (Sprint M5 / $-3, migration 0100). Exercises
 * grant → partial-spend → rollover (add, not replace) → FIFO-by-expiry
 * consumption → lapse-at-expiry, Individual's 0-month (use-it-or-lose-it)
 * expiry, and top-up credits staying untouched throughout.
 */
describe.runIf(RUN)("bundle-grants — carry-over model", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const clerkId = `bgrant_${Math.random().toString(36).slice(2, 10)}`;
  const rolloverUserId = randomUUID();
  const individualUserId = randomUUID();
  const topupUserId = randomUUID();

  const rolloverAccount = randomUUID();
  const individualAccount = randomUUID();
  const topupAccount = randomUUID();

  async function readAccount(accountId: string) {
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

  async function readGrants(accountId: string) {
    return db
      .select({
        id: bundleCreditGrants.id,
        creditsGranted: bundleCreditGrants.creditsGranted,
        creditsRemaining: bundleCreditGrants.creditsRemaining,
        expiresAt: bundleCreditGrants.expiresAt,
      })
      .from(bundleCreditGrants)
      .where(eq(bundleCreditGrants.accountId, accountId))
      .orderBy(bundleCreditGrants.grantedAt);
  }

  async function ledgerKinds(accountId: string) {
    const rows = await db
      .select({ kind: creditLedger.kind, credits: creditLedger.credits })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, accountId));
    return rows;
  }

  /** Force a grant row's expires_at into the past, simulating its carry
   *  window elapsing without waiting real months. */
  async function expireGrant(grantId: string) {
    await migrator.unsafe(
      `UPDATE bundle_credit_grants SET expires_at = NOW() - interval '1 day' WHERE id = $1`,
      [grantId]
    );
  }

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${rolloverUserId}, ${`${clerkId}_rollover@test.local`}, 'Bundle Grants Test — rollover', ${`${clerkId}_rollover`}),
      (${individualUserId}, ${`${clerkId}_individual@test.local`}, 'Bundle Grants Test — individual', ${`${clerkId}_individual`}),
      (${topupUserId}, ${`${clerkId}_topup@test.local`}, 'Bundle Grants Test — topup', ${`${clerkId}_topup`})`;

    await migrator`INSERT INTO credit_accounts (id, owner_type, owner_id, plan) VALUES
      (${rolloverAccount}, 'user', ${rolloverUserId}, 'pro'),
      (${individualAccount}, 'user', ${individualUserId}, 'individual'),
      (${topupAccount}, 'user', ${topupUserId}, 'pro')`;
  });

  afterAll(async () => {
    const accounts = [rolloverAccount, individualAccount, topupAccount];
    await migrator`DELETE FROM credit_ledger WHERE account_id IN ${migrator(accounts)}`;
    await migrator`DELETE FROM bundle_credit_grants WHERE account_id IN ${migrator(accounts)}`;
    await migrator`DELETE FROM credit_accounts WHERE id IN ${migrator(accounts)}`;
    await migrator`DELETE FROM users WHERE id IN ${migrator([
      rolloverUserId,
      individualUserId,
      topupUserId,
    ])}`;
    await migrator.end();
  });

  it("grant → partial-spend → rollover ADDS (not replaces) → FIFO-by-expiry spend → lapse claws back exactly the remainder", async () => {
    // t0: first Pro cycle grant (carryOverMonths=2).
    const g1 = await grantTierCycleCredits(db, {
      accountId: rolloverAccount,
      tier: "pro",
      credits: 220,
      carryOverMonths: 2,
    });
    expect(g1.balanceAfter).toBe(220);
    expect(g1.sweptExpired).toBe(0);

    // Partial spend.
    await debitAccountCredits(db, { accountId: rolloverAccount, credits: 50 });
    let acct = await readAccount(rolloverAccount);
    expect(acct.bundle).toBe(170);

    let grants = await readGrants(rolloverAccount);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.creditsRemaining).toBe(170);
    const g1Id = grants[0]!.id;

    // t1: next cycle's charge lands while G1 (170 remaining) is still
    // well within its 3-month window — the grant must ADD, not replace.
    const g2 = await grantTierCycleCredits(db, {
      accountId: rolloverAccount,
      tier: "pro",
      credits: 220,
      carryOverMonths: 2,
    });
    expect(g2.sweptExpired).toBe(0); // G1 not expired yet — nothing swept
    acct = await readAccount(rolloverAccount);
    expect(acct.bundle).toBe(170 + 220); // carried 170 PLUS the new 220

    grants = await readGrants(rolloverAccount);
    expect(grants).toHaveLength(2);
    const g2Row = grants.find((g) => g.id !== g1Id)!;

    // Spend more than G2 alone holds — FIFO must drain the
    // OLDER-expiring G1 first, then spill into G2.
    await debitAccountCredits(db, { accountId: rolloverAccount, credits: 300 });
    grants = await readGrants(rolloverAccount);
    const g1After = grants.find((g) => g.id === g1Id)!;
    const g2After = grants.find((g) => g.id === g2Row.id)!;
    expect(g1After.creditsRemaining).toBe(0); // drained fully (170)
    expect(g2After.creditsRemaining).toBe(90); // 220 - (300 - 170)
    acct = await readAccount(rolloverAccount);
    expect(acct.bundle).toBe(90);

    // t2: force G2 into the past (simulate its 3-month carry window
    // elapsing) and sweep — must claw back EXACTLY its 90 remaining, via
    // a direct sweep call (mirrors the daily cron / next gate-check).
    await expireGrant(g2Row.id);
    const swept = await db.transaction((tx) =>
      sweepExpiredBundleGrants(tx as unknown as Database, rolloverAccount)
    );
    expect(swept).toBe(90);
    acct = await readAccount(rolloverAccount);
    expect(acct.bundle).toBe(0);
    expect(acct.balance).toBe(acct.bundle + acct.topup);

    const kinds = await ledgerKinds(rolloverAccount);
    expect(kinds.filter((k) => k.kind === "cycle_grant")).toHaveLength(2);
    expect(kinds.filter((k) => k.kind === "bundle_carryover_lapse")).toEqual([
      { kind: "bundle_carryover_lapse", credits: -90 },
    ]);
  });

  it("Individual (0-month carry): an unused grant lapses at its own cycle boundary, then a fresh grant lands clean", async () => {
    const first = await grantTierCycleCredits(db, {
      accountId: individualAccount,
      tier: "individual",
      credits: 80,
      carryOverMonths: 0,
    });
    expect(first.balanceAfter).toBe(80);

    const grants = await readGrants(individualAccount);
    expect(grants).toHaveLength(1);

    // Force the grant into the past (simulate its ~1-month window
    // elapsing with nothing spent) and let the NEXT cycle's grant sweep
    // it — grantTierCycleCredits sweeps before granting.
    await expireGrant(grants[0]!.id);
    const second = await grantTierCycleCredits(db, {
      accountId: individualAccount,
      tier: "individual",
      credits: 80,
      carryOverMonths: 0,
    });
    expect(second.sweptExpired).toBe(80); // the whole unused first grant lapsed
    const acct = await readAccount(individualAccount);
    expect(acct.bundle).toBe(80); // NOT 160 — old grant did not carry

    const kinds = await ledgerKinds(individualAccount);
    expect(kinds.filter((k) => k.kind === "bundle_carryover_lapse")).toEqual([
      { kind: "bundle_carryover_lapse", credits: -80 },
    ]);
  });

  it("top-up credits are never touched by grant/sweep/consume — bundle-first spend order is preserved", async () => {
    await grantTierCycleCredits(db, {
      accountId: topupAccount,
      tier: "pro",
      credits: 10,
      carryOverMonths: 2,
    });
    await grantCredits(db, { accountId: topupAccount, credits: 50, kind: "topup" });

    let acct = await readAccount(topupAccount);
    expect(acct).toEqual({ balance: 60, bundle: 10, topup: 50 });

    // Spend 30: bundle (10) absorbed first, remaining 20 draws from topup.
    await debitAccountCredits(db, { accountId: topupAccount, credits: 30 });
    acct = await readAccount(topupAccount);
    expect(acct).toEqual({ balance: 30, bundle: 0, topup: 30 });

    const grants = await readGrants(topupAccount);
    expect(grants[0]!.creditsRemaining).toBe(0); // bundle grant fully consumed

    // A sweep with nothing left to sweep (remaining already 0) is a
    // pure no-op — topup untouched.
    const swept = await db.transaction((tx) =>
      sweepExpiredBundleGrants(tx as unknown as Database, topupAccount)
    );
    expect(swept).toBe(0);
    acct = await readAccount(topupAccount);
    expect(acct.topup).toBe(30);
  });

  it("getAccountGateState sweeps before reading — the gate never sees a stale-positive balance", async () => {
    const acctId = randomUUID();
    const userId = randomUUID();
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}_gate@test.local`}, 'Bundle Grants Test — gate', ${`${clerkId}_gate`})`;
    await migrator`INSERT INTO credit_accounts (id, owner_type, owner_id, plan)
      VALUES (${acctId}, 'user', ${userId}, 'individual')`;

    const grant = await grantTierCycleCredits(db, {
      accountId: acctId,
      tier: "individual",
      credits: 80,
      carryOverMonths: 0,
    });
    expect(grant.balanceAfter).toBe(80);

    const grants = await readGrants(acctId);
    await expireGrant(grants[0]!.id);

    const state = await db.transaction((tx) =>
      getAccountGateState(tx as unknown as Database, acctId)
    );
    expect(state?.balanceCredits).toBe(0); // swept before the read, not stale 80

    await migrator`DELETE FROM credit_ledger WHERE account_id = ${acctId}`;
    await migrator`DELETE FROM bundle_credit_grants WHERE account_id = ${acctId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${acctId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
  });
});
