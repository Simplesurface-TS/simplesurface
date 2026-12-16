/**
 * Error-path billing semantics (repo-review C2, 2026-07-02; consistency
 * fix M3-E / E3, money recce P1 #5, 2026-07-11).
 *
 * A metered event is written only AFTER its provider call completes, so
 * every `succeeded` event on an errored OR aborted run is spend we
 * already paid the provider for and work the run genuinely consumed.
 * Every end of a turn (answered, stopped, failed, deadline, restart)
 * goes through `settleTurnUsage` (the one billing rule, CEO 22 Oct
 * 2026): it settles the succeeded events and closes only the turn's
 * unfinished ones as not billable — a
 * deliberate, owner-ratified policy change: abort previously voided
 * the ENTIRE run regardless of how much had already streamed, which
 * was both a cancel-at-99% gaming vector (keep all the content, pay
 * nothing) and inconsistent with the error arm's own "charge for what
 * was delivered" rule.
 *
 * These specs exercise the (now-identical) composition directly
 * against the credits primitives, DB-backed (same runIf gate as the
 * settlement suite — executes in CI's db-tests job / locally with
 * DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts, creditLedger, meteredUsageEvents } from "../../../db/schema.js";
import { settleTurnUsage } from "../metered-usage.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("error-path usage settlement", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const erroredRunId = randomUUID();
  const abortedRunId = randomUUID();
  const accountId = randomUUID();
  const clerkId = `metered_error_${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Error Settlement Test', ${clerkId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Error Settlement Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Error Settlement WS', ${userId}, ${orgId})`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${erroredRunId}, ${workspaceId}, ${userId}, 'Errored Run')`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${abortedRunId}, ${workspaceId}, ${userId}, 'Aborted Run')`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await migrator`DELETE FROM metered_usage_events
      WHERE moe_run_id IN (${erroredRunId}, ${abortedRunId})`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${erroredRunId}, ${abortedRunId})`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  const baseEvent = (runId: string) => ({
    userId,
    workspaceId,
    accountId,
    moeRunId: runId,
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    operation: "llm.chat",
    marginPct: "20.0000",
    creditValueUsd: "0.055556",
  });

  it("run error settles the succeeded rounds and voids only unfinished work", async () => {
    // Two rounds completed (metered as succeeded), a third was in flight
    // when the run died. currentTurnUsageKeys carries all three keys.
    const keys = [
      `${erroredRunId}:turn-1:1:llm.chat`,
      `${erroredRunId}:turn-1:2:llm.chat`,
      `${erroredRunId}:turn-1:3:llm.chat`,
    ] as const;
    await db.insert(meteredUsageEvents).values([
      {
        ...baseEvent(erroredRunId),
        idempotencyKey: keys[0],
        providerCostUsd: "0.010000",
        customerCostUsd: "0.012000",
        creditsCharged: 1,
        status: "succeeded",
        billable: true,
      },
      {
        ...baseEvent(erroredRunId),
        idempotencyKey: keys[1],
        providerCostUsd: "0.020000",
        customerCostUsd: "0.024000",
        creditsCharged: 2,
        status: "succeeded",
        billable: true,
      },
      {
        ...baseEvent(erroredRunId),
        idempotencyKey: keys[2],
        providerCostUsd: "0.000000",
        customerCostUsd: "0.000000",
        creditsCharged: 0,
        status: "pending",
        billable: false,
      },
    ]);

    // The one billing rule (settleTurnUsage): settle what was metered, close the
    // unfinished remainder as not billable.
    const settled = (await settleTurnUsage(db, {
      moeRunId: erroredRunId,
      userId,
      idempotencyKeys: [...keys],
      unmetered: false,
      description: "Moe metered usage (run errored)",
    }))!;

    // Floor-and-carry (2026-09-04, queue item 03): succeeded events cost
    // $0.012 + $0.024 = $0.036 → 0.036/0.055556 ≈ 0.648 credits. Below
    // one whole credit on this fresh account, so ZERO is debited and
    // ~0.648 is carried — not the sum of per-event ceils (3), and not
    // the old ceil-once-per-settlement result (1) either.
    expect(settled).toMatchObject({ creditsCharged: 0, alreadySettled: false });
    expect(settled.ledgerId).toEqual(expect.any(String));

    const events = await db
      .select({
        idempotencyKey: meteredUsageEvents.idempotencyKey,
        status: meteredUsageEvents.status,
        billable: meteredUsageEvents.billable,
        creditsCharged: meteredUsageEvents.creditsCharged,
        settledLedgerId: meteredUsageEvents.settledLedgerId,
        freeReason: meteredUsageEvents.freeReason,
      })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.moeRunId, erroredRunId));
    expect(events).toEqual(
      expect.arrayContaining([
        // Succeeded rounds: billed and settled, status untouched.
        expect.objectContaining({
          idempotencyKey: keys[0],
          status: "succeeded",
          billable: true,
          creditsCharged: 1,
          settledLedgerId: settled.ledgerId,
        }),
        expect.objectContaining({
          idempotencyKey: keys[1],
          status: "succeeded",
          billable: true,
          creditsCharged: 2,
          settledLedgerId: settled.ledgerId,
        }),
        // In-flight round: closed as not billable, never billed.
        expect.objectContaining({
          idempotencyKey: keys[2],
          status: "pending",
          billable: false,
          creditsCharged: 0,
          settledLedgerId: null,
          freeReason: "not_completed",
        }),
      ])
    );

    // The account was NOT debited — the succeeded rounds' cost (~0.648
    // credits) is carried as the account's remainder, not force-rounded
    // up. The next test picks up from here and crosses the boundary.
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
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.036 / 0.055556, 5);
  });

  it("user cancel (abort) now settles succeeded rounds and voids only the unfinished remainder — same as error (E3)", async () => {
    const keys = [
      `${abortedRunId}:turn-1:1:llm.chat`,
      `${abortedRunId}:turn-1:2:llm.chat`,
      `${abortedRunId}:turn-1:3:llm.chat`,
    ] as const;
    await db.insert(meteredUsageEvents).values([
      {
        ...baseEvent(abortedRunId),
        idempotencyKey: keys[0],
        providerCostUsd: "0.030000",
        customerCostUsd: "0.036000",
        creditsCharged: 3,
        status: "succeeded",
        billable: true,
      },
      {
        ...baseEvent(abortedRunId),
        idempotencyKey: keys[1],
        providerCostUsd: "0.010000",
        customerCostUsd: "0.012000",
        creditsCharged: 1,
        status: "succeeded",
        billable: true,
      },
      // The round in flight when the analyst cancelled — never billed.
      {
        ...baseEvent(abortedRunId),
        idempotencyKey: keys[2],
        providerCostUsd: "0.000000",
        customerCostUsd: "0.000000",
        creditsCharged: 0,
        status: "pending",
        billable: false,
      },
    ]);

    // A Stop goes through the same rule as a failure (settleTurnUsage): settle
    // what was metered, close the unfinished remainder.
    const settled = (await settleTurnUsage(db, {
      moeRunId: abortedRunId,
      userId,
      idempotencyKeys: [...keys],
      unmetered: false,
      description: "Moe metered usage (run aborted)",
    }))!;

    // This run's own succeeded events cost $0.036 + $0.012 = $0.048 →
    // ~0.864 credits. Combined with the ~0.648 the PREVIOUS test carried
    // on this account: 0.648 + 0.864 ≈ 1.512 → floors to 1 credit
    // debited, ~0.512 carried forward. Crosses the boundary — this
    // run's own cost alone (0.864) would not have.
    expect(settled).toMatchObject({ creditsCharged: 1, alreadySettled: false });

    const events = await db
      .select({
        idempotencyKey: meteredUsageEvents.idempotencyKey,
        status: meteredUsageEvents.status,
        billable: meteredUsageEvents.billable,
        creditsCharged: meteredUsageEvents.creditsCharged,
        settledLedgerId: meteredUsageEvents.settledLedgerId,
        freeReason: meteredUsageEvents.freeReason,
      })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.moeRunId, abortedRunId));
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          idempotencyKey: keys[0],
          status: "succeeded",
          billable: true,
          creditsCharged: 3,
          settledLedgerId: settled.ledgerId,
        }),
        expect.objectContaining({
          idempotencyKey: keys[1],
          status: "succeeded",
          billable: true,
          creditsCharged: 1,
          settledLedgerId: settled.ledgerId,
        }),
        expect.objectContaining({
          idempotencyKey: keys[2],
          status: "pending",
          billable: false,
          creditsCharged: 0,
          settledLedgerId: null,
          freeReason: "not_completed",
        }),
      ])
    );

    // The 1 credit debited here is the FIRST debit on this account —
    // the errored-run test above carried its cost as a remainder rather
    // than debiting. A ledger row exists for both runs (the errored
    // run's zero-credit settlement still wrote one), but only this
    // run's row actually moved the balance: 100 → 99.
    const ledgerRows = await db
      .select({ moeRunId: creditLedger.moeRunId, credits: creditLedger.credits })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, accountId));
    expect(ledgerRows).toEqual(
      expect.arrayContaining([
        { moeRunId: erroredRunId, credits: 0 },
        { moeRunId: abortedRunId, credits: -1 },
      ])
    );
    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        lifetimeSpentCredits: creditAccounts.lifetimeSpentCredits,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account).toEqual({ balanceCredits: 99, lifetimeSpentCredits: 1 });
  });
});
