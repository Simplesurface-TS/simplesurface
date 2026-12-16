import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { creditAccounts, creditLedger, meteredUsageEvents } from "../../../db/schema.js";
import { settleUsageForRun } from "../metered-usage.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("settleUsageForRun", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const runId = randomUUID();
  const accountId = randomUUID();
  const clerkId = `metered_settle_${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Metered Settlement Test', ${clerkId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Metered Settlement Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Metered Settlement WS', ${userId}, ${orgId})`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${runId}, ${workspaceId}, ${userId}, 'Metered Settlement Run')`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await migrator`DELETE FROM metered_usage_events WHERE moe_run_id = ${runId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await migrator`DELETE FROM moe_runs WHERE id = ${runId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("settles only the supplied current-turn idempotency keys", async () => {
    await db.insert(meteredUsageEvents).values([
      {
        idempotencyKey: `${runId}:turn-1:1:llm.chat`,
        userId,
        workspaceId,
        accountId,
        moeRunId: runId,
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        operation: "llm.chat",
        providerCostUsd: "0.010000",
        customerCostUsd: "0.012000",
        creditsCharged: 1,
        marginPct: "20.0000",
        creditValueUsd: "0.055556",
        status: "succeeded",
        billable: true,
      },
      {
        idempotencyKey: `${runId}:turn-5:1:llm.chat`,
        userId,
        workspaceId,
        accountId,
        moeRunId: runId,
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        operation: "llm.chat",
        providerCostUsd: "0.020000",
        customerCostUsd: "0.024000",
        creditsCharged: 2,
        marginPct: "20.0000",
        creditValueUsd: "0.055556",
        status: "succeeded",
        billable: true,
      },
    ]);

    const result = await settleUsageForRun(db, {
      moeRunId: runId,
      userId,
      idempotencyKeys: [`${runId}:turn-5:1:llm.chat`],
    });

    // Floor-and-carry (2026-09-04, queue item 03): the single settled
    // event costs $0.024 at the $0.055556 peg → 0.024 / 0.055556 ≈ 0.432
    // credits. Below one whole credit, so this fresh account debits
    // ZERO and carries ~0.432 as its remainder — the pre-2026-09-04
    // behavior ceiled this to 1 credit alone. (The event's own stored
    // `credits_charged` of 2 is a per-event display figure that
    // settlement never summed, before or after this fix.)
    expect(result).toMatchObject({
      creditsCharged: 0,
      providerCostUsd: 0.02,
      customerCostUsd: 0.024,
      alreadySettled: false,
    });
    expect(result.ledgerId).toEqual(expect.any(String));
    // Item E — the settle result carries balanceAfter so the
    // orchestrator can emit spend:settled without a second balance
    // read. Unchanged from 100 since zero credits were debited.
    expect(result.balanceAfter).toBe(100);

    const events = await db
      .select({
        idempotencyKey: meteredUsageEvents.idempotencyKey,
        settledLedgerId: meteredUsageEvents.settledLedgerId,
      })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.moeRunId, runId));
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          idempotencyKey: `${runId}:turn-1:1:llm.chat`,
          settledLedgerId: null,
        }),
        expect.objectContaining({
          idempotencyKey: `${runId}:turn-5:1:llm.chat`,
          settledLedgerId: result.ledgerId,
        }),
      ])
    );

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
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.024 / 0.055556, 5);

    const ledgerRows = await db
      .select({
        credits: creditLedger.credits,
        costUsd: creditLedger.costUsd,
        moeRunId: creditLedger.moeRunId,
      })
      .from(creditLedger)
      .where(eq(creditLedger.accountId, accountId));
    expect(ledgerRows).toEqual([
      {
        credits: 0,
        costUsd: "0.020000",
        moeRunId: runId,
      },
    ]);
  });

  it("a turn on the same run whose fraction crosses the boundary (with the carried remainder) debits exactly 1", async () => {
    // Continues from the ~0.432 remainder the previous test left on
    // this account (same shared accountId). A third turn costing $0.06
    // at the SAME $0.055556 peg (~1.08 credit-fraction) pushes the
    // total to 0.432 + 1.08 ≈ 1.512 → floor to 1 credit debited, ~0.512
    // carried forward. Confirms the remainder survives across
    // SEPARATE settleUsageForRun calls on the same run, not just
    // within one call.
    await db.insert(meteredUsageEvents).values([
      {
        idempotencyKey: `${runId}:turn-9:1:llm.chat`,
        userId,
        workspaceId,
        accountId,
        moeRunId: runId,
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        operation: "llm.chat",
        providerCostUsd: "0.050000",
        customerCostUsd: "0.060000",
        creditsCharged: 2,
        marginPct: "20.0000",
        creditValueUsd: "0.055556",
        status: "succeeded",
        billable: true,
      },
    ]);

    const result = await settleUsageForRun(db, {
      moeRunId: runId,
      userId,
      idempotencyKeys: [`${runId}:turn-9:1:llm.chat`],
    });

    expect(result.alreadySettled).toBe(false);
    expect(result.creditsCharged).toBe(1);
    expect(result.balanceAfter).toBe(99);

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        lifetimeSpentCredits: creditAccounts.lifetimeSpentCredits,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account!.balanceCredits).toBe(99);
    expect(account!.lifetimeSpentCredits).toBe(1);
  });

  // Regression guard for A1 (migration 0090): a conversation is ONE moe_runs
  // row continued across turns, and each turn settles its own usage. The old
  // per-run unique debit index (credit_ledger_moe_run_debit_uidx) made the 2nd
  // turn's settlement throw a unique violation, erroring the run and stranding
  // its usage. Two sequential settlements of DISJOINT turns on the same run
  // must now each produce their own debit row.
  it("settles multiple turns of the same run into separate debit rows (no per-run collision)", async () => {
    // Own user (credit_accounts is unique per owner) + run + account.
    const user2 = randomUUID();
    const clerk2 = `metered_multiturn_${Math.random().toString(36).slice(2, 10)}`;
    const run2 = randomUUID();
    const acct2 = randomUUID();
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${user2}, ${`${clerk2}@test.local`}, 'Multi-turn Settlement Test', ${clerk2})`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${run2}, ${workspaceId}, ${user2}, 'Multi-turn Settlement Run')`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${acct2}, 'user', ${user2}, 'trial', 100, 100)`;

    const turnEvent = (
      turn: string,
      credits: number,
      providerCost: string,
      customerCost: string
    ) => ({
      idempotencyKey: `${run2}:${turn}:1:llm.chat`,
      userId: user2,
      workspaceId,
      accountId: acct2,
      moeRunId: run2,
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "llm.chat",
      providerCostUsd: providerCost,
      customerCostUsd: customerCost,
      creditsCharged: credits,
      marginPct: "20.0000",
      creditValueUsd: "0.100000",
      status: "succeeded" as const,
      billable: true,
    });

    // Turn 1 lands + settles. ceil-once at the $0.10 peg: $0.30 → 3 credits.
    await db.insert(meteredUsageEvents).values([turnEvent("turn-1", 3, "0.250000", "0.300000")]);
    const first = await settleUsageForRun(db, {
      moeRunId: run2,
      userId: user2,
      idempotencyKeys: [`${run2}:turn-1:1:llm.chat`],
    });
    expect(first).toMatchObject({ creditsCharged: 3, alreadySettled: false });
    expect(first.ledgerId).toEqual(expect.any(String));

    // Turn 2 of the SAME run lands + settles — this is the path the old unique
    // index broke. It must succeed and mint a SECOND debit row. $0.20 → 2 credits.
    await db.insert(meteredUsageEvents).values([turnEvent("turn-2", 2, "0.166667", "0.200000")]);
    const second = await settleUsageForRun(db, {
      moeRunId: run2,
      userId: user2,
      idempotencyKeys: [`${run2}:turn-2:1:llm.chat`],
    });
    expect(second).toMatchObject({ creditsCharged: 2, alreadySettled: false });
    expect(second.ledgerId).toEqual(expect.any(String));
    expect(second.ledgerId).not.toEqual(first.ledgerId);

    // Two distinct debit rows for the one run; both turns' credits applied.
    const debits = await db
      .select({ credits: creditLedger.credits })
      .from(creditLedger)
      .where(eq(creditLedger.moeRunId, run2));
    expect(debits.map((d) => d.credits).sort((a, b) => a - b)).toEqual(
      [-3, -2].sort((a, b) => a - b)
    );

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        lifetimeSpentCredits: creditAccounts.lifetimeSpentCredits,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, acct2));
    expect(account).toEqual({ balanceCredits: 95, lifetimeSpentCredits: 5 });

    await migrator`DELETE FROM credit_ledger WHERE account_id = ${acct2}`;
    await migrator`DELETE FROM metered_usage_events WHERE moe_run_id = ${run2}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${acct2}`;
    await migrator`DELETE FROM moe_runs WHERE id = ${run2}`;
    await migrator`DELETE FROM users WHERE id = ${user2}`;
  });
});
