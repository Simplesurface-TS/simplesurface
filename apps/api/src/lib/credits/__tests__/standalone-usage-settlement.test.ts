/**
 * recordAndSettleStandaloneUsage (repo-review C3, 2026-07-02; lazy
 * provisioning added for #17, 2026-07-15; floor-and-carry 2026-09-04,
 * queue item 03).
 *
 * Document AI PDF extraction incurs real provider cost outside a
 * moe_run, so it can't ride settleUsageForRun (which keys on
 * moe_run_id). This helper records the metered event and settles it
 * into an atomic credit-ledger debit in one transaction. These specs
 * pin the behaviors the route relies on:
 *   1. a paid call whose cost alone is below one credit is recorded and
 *      SETTLED (a ledger row is written, the event is marked settled)
 *      but debits ZERO credits — the cost is carried as a fraction on
 *      the account, not force-rounded up. Before 2026-09-04 this ceiled
 *      to a whole credit every time, which is the exact overcharge this
 *      migration fixes: a $0.05 (~0.6-credit-fraction) extraction billed
 *      a WHOLE credit alone, every time, forever.
 *   2. a SECOND call on the same account whose fraction crosses the
 *      1-credit boundary debits exactly 1, with the leftover carried —
 *      not 2, and not 0.
 *   3. replaying the same idempotency key never double-charges;
 *   4. a BILLABLE user with no credit account gets one lazily
 *      provisioned (via `deps.ensureAccount`) and their spend IS
 *      tracked against it — #17, the fix. Before this, this case
 *      matched case 6 below and stayed permanently unmetered. "Tracked"
 *      no longer implies "immediately debited" post-floor-and-carry — a
 *      single small call still carries as a fraction like case 1.
 *   5. an UNMETERED (admin) user with no credit account gets no
 *      account provisioned and stays unbilled — mirrors the
 *      orchestrator's own `isUnmeteredUser` guard; deliberately-
 *      nonbillable users must not be provisioned as a side effect.
 *   6. a provisioning failure (deps.ensureAccount throws) degrades to
 *      exactly the pre-#17 shape: event still recorded, freeReason
 *      "no_account", nothing debited, response unaffected.
 *
 * DB-backed (runs in CI's db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts, creditLedger, meteredUsageEvents } from "../../../db/schema.js";
import { recordAndSettleStandaloneUsage } from "../metered-usage.js";
import { provisionAccount } from "../provisioning.js";
import { STARTING_BALANCE_CREDITS } from "../burn-table.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("recordAndSettleStandaloneUsage", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  // Real provisioning (BYPASSRLS-equivalent — this test connects with the
  // migrator role) — exercises the same primitive plugins/db.ts wraps as
  // the `ensureUserBillingAccount` decorator, not a fake.
  const ensureAccount = async (uid: string): Promise<void> => {
    await provisionAccount(db, { ownerType: "user", ownerId: uid });
  };
  const throwingEnsureAccount = async (): Promise<void> => {
    throw new Error("provisioning db hiccup");
  };

  const userId = randomUUID();
  const noAccountBillableUserId = randomUUID();
  const noAccountAdminUserId = randomUUID();
  const provisionFailureUserId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const accountId = randomUUID();
  const clerkId = `standalone_settle_${Math.random().toString(36).slice(2, 10)}`;
  const allUserIds = [
    userId,
    noAccountBillableUserId,
    noAccountAdminUserId,
    provisionFailureUserId,
  ];

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Standalone Settle Test', ${clerkId})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${noAccountBillableUserId}, ${`${clerkId}_noacct@test.local`}, 'No Account Billable', ${`${clerkId}_noacct`})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id, role)
      VALUES (${noAccountAdminUserId}, ${`${clerkId}_admin@test.local`}, 'No Account Admin', ${`${clerkId}_admin`}, 'admin')`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${provisionFailureUserId}, ${`${clerkId}_failure@test.local`}, 'Provision Failure', ${`${clerkId}_failure`})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Standalone Settle Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Standalone Settle WS', ${userId}, ${orgId})`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId} OR account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id = ${noAccountBillableUserId})`;
    await migrator`DELETE FROM metered_usage_events WHERE workspace_id = ${workspaceId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId} OR owner_id = ${noAccountBillableUserId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ANY(${allUserIds})`;
    await migrator.end();
  });

  const docaiArgs = (idempotencyKey: string, forUserId = userId) => ({
    idempotencyKey,
    userId: forUserId,
    orgId: null,
    workspaceId,
    provider: "google_document_ai",
    tool: "pdf_extract",
    operation: "docai.extract",
    units: { pages: 1 },
    providerCostUsd: 0.05,
    action: "pdf_extract",
    description: "PDF region extraction (Document AI)",
    metadata: { documentId: "doc-1", page: 3, kind: "table" },
  });

  it("a single small extraction settles (ledger row written, event marked settled) but debits ZERO credits — carried as remainder", async () => {
    const key = `docai_extract:${randomUUID()}`;
    const result = await recordAndSettleStandaloneUsage(db, docaiArgs(key), { ensureAccount });

    // $0.05 provider → $0.06 with the 20% default margin → 0.6 credits
    // at the default $0.10 credit value. Below 1 whole credit, so
    // floor-and-carry debits ZERO and carries 0.6 as the account's
    // remainder — this is the fix: pre-2026-09-04 this ceiled to 1
    // credit, every time, alone.
    expect(result.alreadySettled).toBe(false);
    expect(result.ledgerId).toEqual(expect.any(String));
    expect(result.providerCostUsd).toBeCloseTo(0.05, 6);
    expect(result.creditsCharged).toBe(0);

    const [event] = await db
      .select()
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, key));
    expect(event).toMatchObject({
      provider: "google_document_ai",
      operation: "docai.extract",
      status: "succeeded",
      billable: true,
      accountId,
      moeRunId: null,
      // Marked settled even at zero credits charged — leaving this
      // null would let a later reconciliation sweep re-query this
      // event and double-count its cost into a fresh remainder.
      settledLedgerId: result.ledgerId,
    });
    expect(Number(event!.providerCostUsd)).toBeCloseTo(0.05, 6);

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        lifetimeSpentCredits: creditAccounts.lifetimeSpentCredits,
        pendingCreditFraction: creditAccounts.pendingCreditFraction,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account!.balanceCredits).toBe(100);
    expect(account!.lifetimeSpentCredits).toBe(0);
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.6, 6);

    const ledgerRows = await db
      .select({ credits: creditLedger.credits, action: creditLedger.action })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, accountId));
    expect(ledgerRows).toEqual([{ credits: 0, action: "pdf_extract" }]);
  });

  it("a SECOND small extraction on the same account crosses the 1-credit boundary and debits exactly 1", async () => {
    // Continues from the account's ~0.6 remainder left by the previous
    // test (same shared accountId/beforeAll fixture). Another $0.05
    // extraction adds another ~0.6 fraction: 0.6 + 0.6 = 1.2 → floor to
    // 1 credit debited, ~0.2 carried forward. Not 2 (that would be the
    // old per-call ceiling reasserting itself); not 0 (that would mean
    // the remainder was silently dropped instead of carried).
    const key = `docai_extract:${randomUUID()}`;
    const result = await recordAndSettleStandaloneUsage(db, docaiArgs(key), { ensureAccount });

    expect(result.alreadySettled).toBe(false);
    expect(result.creditsCharged).toBe(1);

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        lifetimeSpentCredits: creditAccounts.lifetimeSpentCredits,
        pendingCreditFraction: creditAccounts.pendingCreditFraction,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account!.balanceCredits).toBe(99);
    expect(account!.lifetimeSpentCredits).toBe(1);
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.2, 6);
  });

  it("replaying the same idempotency key never double-charges", async () => {
    const key = `docai_extract:${randomUUID()}`;
    const first = await recordAndSettleStandaloneUsage(db, docaiArgs(key), { ensureAccount });
    expect(first.alreadySettled).toBe(false);

    const [before] = await db
      .select({ balanceCredits: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));

    const replay = await recordAndSettleStandaloneUsage(db, docaiArgs(key), { ensureAccount });
    expect(replay.alreadySettled).toBe(true);
    expect(replay.ledgerId).toBe(first.ledgerId);

    const [after] = await db
      .select({ balanceCredits: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(after!.balanceCredits).toBe(before!.balanceCredits);
  });

  it("#17 — a billable user with no credit account gets one lazily provisioned and their spend IS tracked against it", async () => {
    const key = `docai_extract:${randomUUID()}`;
    const result = await recordAndSettleStandaloneUsage(
      db,
      docaiArgs(key, noAccountBillableUserId),
      {
        ensureAccount,
      }
    );

    expect(result.alreadySettled).toBe(false);
    expect(result.ledgerId).toEqual(expect.any(String));
    // Fresh account, single ~0.6-credit-fraction call: below one whole
    // credit, so ZERO is debited — same floor-and-carry outcome as the
    // very first test above, on an independently-provisioned account.
    // #17's fix is that this is TRACKED (ledgerId non-null, account
    // provisioned, pendingCreditFraction now nonzero below) rather than
    // permanently dropped as "no_account" — not that it is necessarily
    // debited on this exact call.
    expect(result.creditsCharged).toBe(0);

    const [account] = await db
      .select({
        id: creditAccounts.id,
        balanceCredits: creditAccounts.balanceCredits,
        pendingCreditFraction: creditAccounts.pendingCreditFraction,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, noAccountBillableUserId));
    expect(account).toBeDefined();
    // Starting balance (payg, #68), untouched — the implicit provisioning
    // side effect is unrelated to and unaffected by this call debiting
    // zero credits.
    expect(account!.balanceCredits).toBe(STARTING_BALANCE_CREDITS);
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.6, 6);

    const [event] = await db
      .select()
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, key));
    expect(event).toMatchObject({
      billable: true,
      accountId: account!.id,
      settledLedgerId: result.ledgerId,
    });
  });

  it("#17 — an unmetered (admin) user with no credit account stays account-less and unbilled", async () => {
    const key = `docai_extract:${randomUUID()}`;
    const result = await recordAndSettleStandaloneUsage(db, docaiArgs(key, noAccountAdminUserId), {
      ensureAccount,
    });

    expect(result.ledgerId).toBeNull();
    expect(result.creditsCharged).toBe(0);

    // The deliberate assertion: no account was provisioned as a side
    // effect for an unmetered user, even though `ensureAccount` above is
    // a real, working provisioner.
    const adminAccounts = await db
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, noAccountAdminUserId));
    expect(adminAccounts).toHaveLength(0);

    const [event] = await db
      .select()
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, key));
    expect(event).toMatchObject({
      billable: false,
      freeReason: "no_account",
      creditsCharged: 0,
      settledLedgerId: null,
      accountId: null,
    });
    // Provider cost is still recorded honestly for observability.
    expect(Number(event!.providerCostUsd)).toBeCloseTo(0.05, 6);
  });

  it("#17 — a provisioning failure degrades to the pre-#17 no_account shape, response unaffected", async () => {
    const key = `docai_extract:${randomUUID()}`;
    const result = await recordAndSettleStandaloneUsage(
      db,
      docaiArgs(key, provisionFailureUserId),
      { ensureAccount: throwingEnsureAccount }
    );

    expect(result.ledgerId).toBeNull();
    expect(result.creditsCharged).toBe(0);
    expect(result.alreadySettled).toBe(false);

    const failureAccounts = await db
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, provisionFailureUserId));
    expect(failureAccounts).toHaveLength(0);

    const [event] = await db
      .select()
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, key));
    expect(event).toMatchObject({
      billable: false,
      freeReason: "no_account",
      creditsCharged: 0,
      settledLedgerId: null,
    });
  });
});
