/**
 * Money M1: every ending says its amount, by one charge rule.
 *   - chargeStatus: never charged for an admin, a free-domain account and no account; charged otherwise.
 *   - chargeMeteredWork (file and workflow jobs): a free-domain account is "not charged", never "charged $0".
 *   - endStrandedTurn (the stale-run reaper's close of a turn a crash cut off): one debit for what the turn metered,
 *     then a done line whose price is that debit's customer cost; a second close writes nothing new.
 *
 * DB-backed (runs in CI's db-tests job; skips without DATABASE_URL). The stranded run is closed directly, never left
 * 'running', so the reaper suites running beside this one never see it.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditLedger, meteredUsageEvents, moeMessages } from "../../db/schema.js";
import { chargeMeteredWork, chargeStatus, getBillingPolicy } from "../credits/metered-usage.js";
import { endStrandedTurn } from "../ended-turn.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("money M1: one charge rule, every ending says its amount", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;
  const ensureAccount = async (): Promise<void> => {};

  const tag = `money_m1_${Math.random().toString(36).slice(2, 10)}`;
  const metered = randomUUID();
  const admin = randomUUID();
  const freeDomain = randomUUID();
  const noAccount = randomUUID();
  const users = [metered, admin, freeDomain, noAccount];
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const meteredAccount = randomUUID();
  const freeAccount = randomUUID();
  const runId = randomUUID();
  const roundId = randomUUID();
  let freeEmailDomain = "simplesurface.ai";

  beforeAll(async () => {
    freeEmailDomain = (await getBillingPolicy(db)).freeDomains[0] ?? "simplesurface.ai";
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${metered}, ${`${tag}@test.local`}, 'Metered', ${tag}),
      (${freeDomain}, ${`${tag}_free@${freeEmailDomain}`}, 'Free domain', ${`${tag}_free`}),
      (${noAccount}, ${`${tag}_none@test.local`}, 'No account', ${`${tag}_none`})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id, role)
      VALUES (${admin}, ${`${tag}_admin@test.local`}, 'Admin', ${`${tag}_admin`}, 'admin')`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${tag}`}, 'Money M1 Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Money M1 WS', ${metered}, ${orgId})`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits) VALUES
      (${meteredAccount}, 'user', ${metered}, 'payg', 100, 100),
      (${freeAccount}, 'user', ${freeDomain}, 'payg', 100, 100)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_messages WHERE run_id = ${runId}`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN (${meteredAccount}, ${freeAccount})`;
    await migrator`DELETE FROM metered_usage_events WHERE user_id = ANY(${users})`;
    await migrator`DELETE FROM moe_runs WHERE id = ${runId}`;
    await migrator`DELETE FROM credit_accounts WHERE id IN (${meteredAccount}, ${freeAccount})`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ANY(${users})`;
    await migrator.end();
  });

  it("chargeStatus: an admin, a free domain and no account are never charged; a metered account is", async () => {
    expect(await chargeStatus(db, { userId: metered, accountId: meteredAccount })).toEqual({
      charged: true,
    });
    expect(await chargeStatus(db, { userId: admin, accountId: null })).toEqual({ charged: false });
    expect(await chargeStatus(db, { userId: admin, accountId: meteredAccount })).toEqual({
      charged: false,
    });
    expect(await chargeStatus(db, { userId: freeDomain, accountId: freeAccount })).toEqual({
      charged: false,
    });
    expect(await chargeStatus(db, { userId: noAccount, accountId: null })).toEqual({
      charged: false,
    });
  });

  const work = (userId: string, idempotencyKey: string) => ({
    idempotencyKey,
    userId,
    orgId: null,
    workspaceId,
    provider: "together",
    operation: "files.pptx",
    providerCostUsd: 0.1,
    action: "make_file",
    description: "Money M1 deck",
  });

  it("chargeMeteredWork: a free-domain account is not charged (charged false, 0), never 'charged $0'", async () => {
    const out = await chargeMeteredWork(db, work(freeDomain, `file-job:${randomUUID()}`), {
      ensureAccount,
    });
    expect(out).toEqual({ chargedUsd: 0, charged: false, alreadySettled: false });
  });

  it("chargeMeteredWork: a metered account is charged its cost plus the margin", async () => {
    const key = `file-job:${randomUUID()}`;
    const out = await chargeMeteredWork(db, work(metered, key), { ensureAccount });
    const policy = await getBillingPolicy(db);
    expect(out.charged).toBe(true);
    expect(out.chargedUsd).toBeCloseTo(0.1 * (1 + policy.marginPct / 100), 6);
    // A replay says what the key charged the first time, still charged.
    const again = await chargeMeteredWork(db, work(metered, key), { ensureAccount });
    expect(again).toMatchObject({ charged: true, alreadySettled: true });
    expect(again.chargedUsd).toBeCloseTo(out.chargedUsd, 6);
  });

  it("endStrandedTurn: charges what the turn metered once, then writes its done line at that amount", async () => {
    // The turn before ended an hour ago; this turn's question, then two paid calls and one cut off mid-flight.
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, round_id, ended_at, last_message_at)
      VALUES (${runId}, ${workspaceId}, ${metered}, 'Stranded', 'errored', ${roundId},
        NOW() - interval '1 hour', NOW())`;
    await migrator`INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num)
      VALUES (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "Q" }])}::jsonb, '[]'::jsonb, 1)`;
    const base = {
      userId: metered,
      workspaceId,
      accountId: meteredAccount,
      moeRunId: runId,
      provider: "together",
      operation: "llm.chat",
      marginPct: "20.0000",
      creditValueUsd: "0.100000",
    };
    await db.insert(meteredUsageEvents).values([
      {
        ...base,
        idempotencyKey: `${runId}:turn-1:1:llm.chat`,
        providerCostUsd: "0.010000",
        customerCostUsd: "0.012000",
        creditsCharged: 1,
        status: "succeeded",
        billable: true,
      },
      {
        ...base,
        idempotencyKey: `${runId}:turn-1:2:exa.search`,
        providerCostUsd: "0.020000",
        customerCostUsd: "0.024000",
        creditsCharged: 1,
        status: "succeeded",
        billable: true,
      },
      {
        ...base,
        idempotencyKey: `${runId}:turn-1:3:llm.chat`,
        providerCostUsd: "0.000000",
        customerCostUsd: "0.000000",
        creditsCharged: 0,
        status: "pending",
        billable: false,
      },
    ]);
    // An earlier attempt of the same question, before the last end: never this turn's.
    await migrator`INSERT INTO metered_usage_events
      (idempotency_key, user_id, workspace_id, account_id, moe_run_id, provider, operation,
       provider_cost_usd, customer_cost_usd, credits_charged, margin_pct, credit_value_usd, status, billable,
       created_at)
      VALUES (${`${runId}:turn-1:9:llm.chat`}, ${metered}, ${workspaceId}, ${meteredAccount}, ${runId},
        'together', 'llm.chat', '0.500000', '0.600000', 6, '20.0000', '0.100000', 'succeeded', true,
        NOW() - interval '2 hours')`;

    const previousEndedAt = new Date(Date.now() - 60 * 60 * 1000);
    const ended = await endStrandedTurn(db, { runId, previousEndedAt });
    expect(ended).toMatchObject({ charged: true });
    expect(ended!.priceUsd).toBeCloseTo(0.036, 6);
    expect(ended!.ledgerId).toEqual(expect.any(String));

    const debits = await db
      .select({ metadata: creditLedger.metadata })
      .from(creditLedger)
      .where(and(eq(creditLedger.moeRunId, runId), eq(creditLedger.kind, "debit")));
    expect(debits).toHaveLength(1);
    expect((debits[0]!.metadata as { customerCostUsd: number }).customerCostUsd).toBeCloseTo(
      0.036,
      6
    );

    // The line: one assistant row, its summary at the debit's amount, charged.
    const rows = await db
      .select({ segments: moeMessages.segments, roundId: moeMessages.roundId })
      .from(moeMessages)
      .where(and(eq(moeMessages.runId, runId), eq(moeMessages.role, "assistant")));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.roundId).toBe(roundId);
    const line = (rows[0]!.segments as { type: string; summary?: Record<string, unknown> }[]).find(
      (s) => s.type === "run_summary"
    )!.summary!;
    expect(line.charged).toBe(true);
    expect(line.priceUsd as number).toBeCloseTo(0.036, 6);

    // The call cut off mid-flight cost nothing; the earlier attempt is left to its own settlement.
    const [cut] = await db
      .select({ freeReason: meteredUsageEvents.freeReason })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, `${runId}:turn-1:3:llm.chat`));
    expect(cut!.freeReason).toBe("not_completed");
    const [earlier] = await db
      .select({ settled: meteredUsageEvents.settledLedgerId })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.idempotencyKey, `${runId}:turn-1:9:llm.chat`));
    expect(earlier!.settled).toBeNull();

    // Closed twice: no second debit, no second line.
    const again = await endStrandedTurn(db, { runId, previousEndedAt });
    expect(again!.ledgerId).toBeNull();
    expect(again!.priceUsd).toBeCloseTo(0.036, 6);
    const debitsAfter = await db
      .select({ id: creditLedger.id })
      .from(creditLedger)
      .where(and(eq(creditLedger.moeRunId, runId), eq(creditLedger.kind, "debit")));
    expect(debitsAfter).toHaveLength(1);
    const rowsAfter = await db
      .select({ id: moeMessages.id })
      .from(moeMessages)
      .where(and(eq(moeMessages.runId, runId), eq(moeMessages.role, "assistant")));
    expect(rowsAfter).toHaveLength(1);
  });
});
