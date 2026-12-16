/**
 * settleStandaloneUsageBatch (#32; floor-and-carry 2026-09-04, queue
 * item 03).
 *
 * Canvas block-summarize records N standalone events (one per block,
 * `recordUsageEvent` — see routes/canvas/index.ts's `onSpend`) before it
 * knows how many blocks a debounced batch will touch, then settles all of
 * them in one call here. This is the standalone-path sibling of
 * `settleUsageForRun`: sum every event's fractional credits at its own
 * snapshotted peg, floor the total exactly once — never once per event
 * — and CARRY whatever's left on the account rather than rounding it
 * away. Before #32, N sub-cent block-summarize events each independently
 * ceiled to a minimum credit; #32 fixed the "once per event" shape by
 * settling the batch as one ceil. But a ceil-once batch STILL force-
 * rounded any positive sum up to at least 1 credit — a real 4-block
 * batch at $0.0032 total spend (well under the $0.10 credit value)
 * still billed 1 whole credit for nothing. Floor-and-carry fixes that:
 * genuinely tiny batched spend now debits ZERO, carried until enough
 * accumulates.
 *
 * These specs pin:
 *   1. N events at a shared peg settle into ONE debit decision based on
 *      the SUM — not the count of events — and a sum below one credit
 *      debits ZERO, carried as the account's remainder (not force-
 *      rounded up).
 *   2. A second batch on the same account, once the carried remainder
 *      plus its own sum crosses the boundary, debits exactly 1 with the
 *      new leftover carried.
 *   3. The ledger row's `usageEventIds` metadata carries every settled
 *      event id (audit trail stays legible at per-block resolution even
 *      though the debit itself is one row) — true even for a zero-
 *      credit settlement, and every event is marked settled either way,
 *      because leaving them unsettled would let a later reconciliation
 *      sweep double-count their cost into a fresh remainder.
 *   4. Replaying the same key set after settlement is exactly-once — no
 *      double charge (same FOR UPDATE / re-evaluate-under-lock guarantee
 *      `settleUsageForRun` already has).
 *   5. An empty key list is a safe no-op.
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
import { recordUsageEvent, settleStandaloneUsageBatch } from "../metered-usage.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("settleStandaloneUsageBatch", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const accountId = randomUUID();
  const clerkId = `settle_batch_${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Settle Batch Test', ${clerkId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Settle Batch Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Settle Batch WS', ${userId}, ${orgId})`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await migrator`DELETE FROM metered_usage_events WHERE workspace_id = ${workspaceId}`;
    await migrator`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("floors ONCE on the sum of 4 sub-cent block-summarize events — debits ZERO, carries the remainder", async () => {
    // Reproduces the real historical shape: 4 blocks at $0.0008 provider
    // cost each ($0.0032 total). Pre-#32, each independently ceiled to 1
    // credit (4 credits / $0.40 total). #32 fixed that to ONE ceil on
    // the sum — but ceil(0.0032/0.1) = ceil(0.032) still forced a WHOLE
    // credit for genuinely sub-credit spend. Floor-and-carry (2026-09-04)
    // is the actual fix: floor(0.032) = 0 credits debited, 0.032 carried
    // as the account's remainder. Rows inserted directly (not via
    // `recordUsageEvent`) with an explicit pegged `creditValueUsd`, same
    // convention as `metered-usage-settlement.test.ts`'s `turnEvent`
    // helper — deterministic regardless of the live `billing_settings`
    // row a given environment happens to have.
    const keys = Array.from({ length: 4 }, (_, i) => `block_summarize:${randomUUID()}_${i}`);
    await db.insert(meteredUsageEvents).values(
      keys.map((idempotencyKey, i) => ({
        idempotencyKey,
        userId,
        orgId,
        workspaceId,
        accountId,
        provider: "anthropic",
        model: "claude-haiku-4-5",
        operation: "llm.block_summarize",
        units: { block: i },
        providerCostUsd: "0.000800",
        customerCostUsd: "0.000800",
        creditsCharged: 1,
        marginPct: "0.0000",
        creditValueUsd: "0.100000",
        status: "succeeded" as const,
        billable: true,
      }))
    );

    const result = await settleStandaloneUsageBatch(db, {
      idempotencyKeys: keys,
      userId,
      action: "block_summarize",
      description: `Canvas block summarization (Haiku) × ${keys.length} blocks`,
    });

    expect(result.alreadySettled).toBe(false);
    expect(result.creditsCharged).toBe(0);
    expect(result.providerCostUsd).toBeCloseTo(0.0032, 6);
    // A ledger row IS still written for a zero-credit settlement — see
    // point 3 above.
    expect(result.ledgerId).toEqual(expect.any(String));
    expect(result.balanceAfter).toBe(100);

    const events = await db
      .select({
        idempotencyKey: meteredUsageEvents.idempotencyKey,
        settledLedgerId: meteredUsageEvents.settledLedgerId,
      })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.workspaceId, workspaceId));
    expect(events).toHaveLength(4);
    for (const event of events) {
      expect(event.settledLedgerId).toBe(result.ledgerId);
    }

    const [ledger] = await db
      .select({
        credits: creditLedger.credits,
        description: creditLedger.description,
        metadata: creditLedger.metadata,
      })
      .from(creditLedger)
      .where(eq(creditLedger.id, result.ledgerId!));
    expect(ledger).toMatchObject({
      credits: 0,
      description: "Canvas block summarization (Haiku) × 4 blocks",
    });
    // Per-block attribution survives in the metadata even though the
    // debit itself is one row — the audit trail stays legible.
    expect((ledger!.metadata as { usageEventIds: string[] }).usageEventIds).toHaveLength(4);

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        pendingCreditFraction: creditAccounts.pendingCreditFraction,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account!.balanceCredits).toBe(100);
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.032, 6);
  });

  it("a second batch on the same account crosses the boundary once the carried remainder is large enough", async () => {
    // Continues from the ~0.032 remainder the previous test left on
    // this account. A batch of 2 events at $0.05 provider cost each
    // (0.6 credit-fraction apiece at the default $0.10 peg — same
    // shape as the standalone-single boundary test) adds 1.2. Total
    // due = 0.032 + 1.2 = 1.232 → floor to 1 credit debited, ~0.232
    // carried forward. Uses `recordUsageEvent` (not raw inserts) so the
    // default billing policy peg is exercised, not a hand-pegged one.
    const keys = [`block_summarize:${randomUUID()}`, `block_summarize:${randomUUID()}`];
    for (const idempotencyKey of keys) {
      await recordUsageEvent(db, {
        idempotencyKey,
        userId,
        orgId,
        workspaceId,
        accountId,
        provider: "anthropic",
        model: "claude-haiku-4-5",
        operation: "llm.block_summarize",
        providerCostUsd: 0.05,
      });
    }

    const result = await settleStandaloneUsageBatch(db, {
      idempotencyKeys: keys,
      userId,
      action: "block_summarize",
      description: "Canvas block summarization (Haiku) × 2 blocks",
    });

    expect(result.alreadySettled).toBe(false);
    expect(result.creditsCharged).toBe(1);
    expect(result.balanceAfter).toBe(99);

    const [account] = await db
      .select({
        balanceCredits: creditAccounts.balanceCredits,
        pendingCreditFraction: creditAccounts.pendingCreditFraction,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(account!.balanceCredits).toBe(99);
    expect(Number(account!.pendingCreditFraction)).toBeCloseTo(0.232, 6);
  });

  it("replaying the same key set after settlement is exactly-once (no double charge)", async () => {
    const key = `block_summarize:${randomUUID()}`;
    await recordUsageEvent(db, {
      idempotencyKey: key,
      userId,
      orgId,
      workspaceId,
      accountId,
      provider: "anthropic",
      model: "claude-haiku-4-5",
      operation: "llm.block_summarize",
      providerCostUsd: 0.05,
    });

    const first = await settleStandaloneUsageBatch(db, {
      idempotencyKeys: [key],
      userId,
      action: "block_summarize",
      description: "Canvas block summarization (Haiku) × 1 block",
    });
    expect(first.alreadySettled).toBe(false);
    expect(first.ledgerId).toEqual(expect.any(String));

    const [before] = await db
      .select({ balanceCredits: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));

    // Same key set, already settled — the FOR UPDATE claim re-evaluates
    // `settled_ledger_id IS NULL` and finds zero rows, so this settles
    // nothing (not "alreadySettled: true" like the single-event path —
    // there's no pre-check here, just an honest zero-event no-op with the
    // same effect: no new ledger row, no new debit).
    const replay = await settleStandaloneUsageBatch(db, {
      idempotencyKeys: [key],
      userId,
      action: "block_summarize",
      description: "Canvas block summarization (Haiku) × 1 block",
    });
    expect(replay.ledgerId).toBeNull();
    expect(replay.creditsCharged).toBe(0);

    const [after] = await db
      .select({ balanceCredits: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, accountId));
    expect(after!.balanceCredits).toBe(before!.balanceCredits);
  });

  it("an empty idempotencyKeys list is a safe no-op", async () => {
    const result = await settleStandaloneUsageBatch(db, {
      idempotencyKeys: [],
      userId,
      action: "block_summarize",
      description: "empty batch",
    });
    expect(result).toEqual({
      ledgerId: null,
      creditsCharged: 0,
      providerCostUsd: 0,
      customerCostUsd: 0,
      alreadySettled: false,
      balanceAfter: null,
    });
  });
});
