/**
 * settlement-reconciler.test.ts — issue #9 remediation.
 *
 * Real-Postgres integration suite (same convention as
 * credits/__tests__/metered-usage-settlement.test.ts) — the reconciler's
 * correctness depends on real transactional/FK semantics (settleUsageForRun's
 * FOR UPDATE claim, the credit_ledger FK, debitAccountCredits' row lock) that
 * a mocked query builder can't faithfully stand in for.
 *
 * LOCK cell for CPO condition 1 (idempotencyKeys trap): "idempotencyKeys
 * constraint gets a LOCK test — a test that calls the reconciler's path
 * against a run with a pre-existing round-1 debit and fails if the legacy
 * no-op branch is taken."
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditAccounts, creditLedger, meteredUsageEvents } from "../../db/schema.js";
import { settleUsageForRun } from "../credits/metered-usage.js";
import { FORWARD_SWEEP_CUTOFF_ISO, reconcileOrphanedUsage } from "../settlement-reconciler.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Test-local synthetic cutoff, injected via forwardCutoffIso — deliberately
 * independent of both real wall-clock "now" and the real production
 * FORWARD_SWEEP_CUTOFF_ISO, so these fixtures stay valid no matter when CI
 * actually runs relative to either. Anchored far enough in the past that
 * FORWARD_OLD is always older than the reconciler's 1h safety-age floor
 * (which IS deliberately relative to real Date.now() — that's the behavior
 * under test) while still being on/after the synthetic cutoff.
 */
const TEST_CUTOFF_ISO = "2020-06-01T00:00:00.000Z";
const CUTOFF = new Date(TEST_CUTOFF_ISO);
/** On/after the synthetic cutoff (forward scope) AND older than the 1h safety floor relative to real now. */
const FORWARD_OLD = new Date(CUTOFF.getTime() + 24 * 60 * 60 * 1000);
/** Before the synthetic cutoff (historic scope). */
const HISTORIC = new Date(CUTOFF.getTime() - 30 * 24 * 60 * 60 * 1000);
/** Forward-scoped under the injected TEST_CUTOFF_ISO but inside the 1h safety-age floor — must never be swept. */
const TOO_FRESH = new Date(Date.now() - 5 * 60 * 1000);

describe.runIf(RUN)("reconcileOrphanedUsage", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const workspaceId = randomUUID();
  let orgId: string;

  async function makeAccount(label: string) {
    const userId = randomUUID();
    const accountId = randomUUID();
    const clerkId = `reconciler_${label}_${Math.random().toString(36).slice(2, 10)}`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, ${label}, ${clerkId})`;
    await migrator`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)`;
    return { userId, accountId };
  }

  async function makeRun(userId: string, title: string) {
    const runId = randomUUID();
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${runId}, ${workspaceId}, ${userId}, ${title})`;
    return runId;
  }

  function event(opts: {
    runId: string;
    userId: string;
    accountId: string | null;
    key: string;
    providerCost: string;
    customerCost: string;
    createdAt: Date;
    settledLedgerId?: string | null;
  }) {
    return {
      idempotencyKey: opts.key,
      userId: opts.userId,
      workspaceId,
      accountId: opts.accountId,
      moeRunId: opts.runId,
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "llm.chat",
      providerCostUsd: opts.providerCost,
      customerCostUsd: opts.customerCost,
      creditsCharged: 1,
      marginPct: "20.0000",
      creditValueUsd: "0.100000",
      status: "succeeded" as const,
      billable: true,
      createdAt: opts.createdAt,
      settledLedgerId: opts.settledLedgerId ?? null,
    };
  }

  let ownerUserId: string;

  beforeAll(async () => {
    orgId = randomUUID();
    ownerUserId = randomUUID();
    const clerkId = `reconciler_owner_${Math.random().toString(36).slice(2, 8)}`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_reconciler_${Math.random().toString(36).slice(2, 8)}`}, 'Reconciler Test Org', true)`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${ownerUserId}, ${`${clerkId}@test.local`}, 'Workspace Owner', ${clerkId})`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Reconciler Test WS', ${ownerUserId}, ${orgId})`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM users WHERE id = ${ownerUserId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
  });

  async function cleanup(accountIds: string[], runIds: string[], userIds: string[]) {
    for (const a of accountIds) await migrator`DELETE FROM credit_ledger WHERE account_id = ${a}`;
    for (const r of runIds)
      await migrator`DELETE FROM metered_usage_events WHERE moe_run_id = ${r}`;
    for (const a of accountIds) await migrator`DELETE FROM credit_accounts WHERE id = ${a}`;
    for (const r of runIds) await migrator`DELETE FROM moe_runs WHERE id = ${r}`;
    for (const u of userIds) await migrator`DELETE FROM users WHERE id = ${u}`;
  }

  it(
    "LOCK (CPO condition 1): settles round-2's orphaned events on a run that already has a round-1 debit " +
      "— fails if the reconciler ever omits idempotencyKeys and hits settleUsageForRun's legacy " +
      "any-existing-debit no-op branch",
    async () => {
      const { userId, accountId } = await makeAccount("lock");
      const runId = await makeRun(userId, "Lock test run");
      try {
        // Round 1: settled normally (real debit exists on this run already —
        // this is precisely the state that trips the idempotencyKeys-omitted
        // short-circuit in settleUsageForRun).
        await db.insert(meteredUsageEvents).values([
          event({
            runId,
            userId,
            accountId,
            key: `${runId}:round-1:1:llm.chat`,
            providerCost: "0.100000",
            customerCost: "0.120000",
            createdAt: HISTORIC,
          }),
        ]);
        const round1 = await settleUsageForRun(db, {
          moeRunId: runId,
          userId,
          idempotencyKeys: [`${runId}:round-1:1:llm.chat`],
        });
        expect(round1.alreadySettled).toBe(false);
        expect(round1.ledgerId).toEqual(expect.any(String));

        // Round 2: orphaned by the #9 bug — never settled, sitting unswept,
        // old enough to clear both the safety-age floor and the historic cutoff.
        await db.insert(meteredUsageEvents).values([
          event({
            runId,
            userId,
            accountId,
            key: `${runId}:round-2:1:llm.chat`,
            providerCost: "0.200000",
            customerCost: "0.240000",
            createdAt: HISTORIC,
          }),
        ]);

        const result = await reconcileOrphanedUsage(db, {
          scope: "historic",
          dryRun: false,
          mode: "recover",
        });

        // The whole point of the LOCK: if the reconciler ever regresses to
        // calling settleUsageForRun WITHOUT idempotencyKeys, round 1's
        // pre-existing debit makes it return alreadySettled=true immediately,
        // and round 2's event is silently never touched — settledRunCount
        // would be 0 and the event would stay unsettled forever.
        expect(result.settledRunCount).toBeGreaterThanOrEqual(1);

        const round2Event = await db
          .select({ settledLedgerId: meteredUsageEvents.settledLedgerId })
          .from(meteredUsageEvents)
          .where(eq(meteredUsageEvents.idempotencyKey, `${runId}:round-2:1:llm.chat`));
        expect(round2Event[0]?.settledLedgerId).toEqual(expect.any(String));
        expect(round2Event[0]?.settledLedgerId).not.toEqual(round1.ledgerId);

        // Two distinct debit rows for the one run — round 1's original
        // settlement untouched, round 2 settled separately by the sweep.
        const debits = await db
          .select({ credits: creditLedger.credits })
          .from(creditLedger)
          .where(eq(creditLedger.moeRunId, runId));
        expect(debits).toHaveLength(2);
      } finally {
        await cleanup([accountId], [runId], [userId]);
      }
    }
  );

  it("CPO condition 2: skips-and-logs an orphaned event with no billing account, never throws, and still processes other runs", async () => {
    const { userId, accountId } = await makeAccount("skip");
    const orphanUserId = randomUUID();
    const clerkId = `reconciler_orphan_${Math.random().toString(36).slice(2, 8)}`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${orphanUserId}, ${`${clerkId}@test.local`}, 'orphan', ${clerkId})`;
    const orphanRunId = await makeRun(orphanUserId, "Missing-account run");
    const healthyRunId = await makeRun(userId, "Healthy run");
    try {
      await db.insert(meteredUsageEvents).values([
        // accountId NULL — simulates an account gone (erasure or any future
        // path that nulls the FK). Must be skipped, not thrown on.
        event({
          runId: orphanRunId,
          userId: orphanUserId,
          accountId: null,
          key: `${orphanRunId}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: HISTORIC,
        }),
        event({
          runId: healthyRunId,
          userId,
          accountId,
          key: `${healthyRunId}:round-1:1:llm.chat`,
          // 2026-09-04: bumped from 0.05/0.06 to safely cross the
          // floor-and-carry 1-credit boundary alone (fraction 1.5 at
          // the $0.10 peg) on this fresh account — this test is about
          // one bad row not halting the sweep, not about credit-
          // rounding boundaries, so the fixture is sized to keep
          // `settledRunCount` unambiguous rather than exercising the
          // carry mechanism (that's settle-standalone-batch.test.ts /
          // standalone-usage-settlement.test.ts's job).
          providerCost: "0.125000",
          customerCost: "0.150000",
          createdAt: HISTORIC,
        }),
      ]);

      const warnCalls: unknown[] = [];
      const logger = { warn: (obj: unknown) => warnCalls.push(obj) };

      const result = await reconcileOrphanedUsage(
        db,
        { scope: "historic", dryRun: false, mode: "recover" },
        logger
      );

      expect(result.skippedMissingAccountCount).toBe(1);
      expect(result.settledRunCount).toBe(1);
      expect(
        warnCalls.some(
          (c) =>
            typeof c === "object" &&
            c !== null &&
            (c as { reason?: string }).reason === "missing_account" &&
            (c as { runId?: string }).runId === orphanRunId
        )
      ).toBe(true);

      // The orphaned event is untouched (never marked settled) — it stays
      // visible/observable for as long as the account remains gone, rather
      // than being silently written off.
      const orphanEvent = await db
        .select({ settledLedgerId: meteredUsageEvents.settledLedgerId })
        .from(meteredUsageEvents)
        .where(eq(meteredUsageEvents.idempotencyKey, `${orphanRunId}:round-1:1:llm.chat`));
      expect(orphanEvent[0]?.settledLedgerId).toBeNull();

      // The healthy run in the SAME sweep was still settled normally — one
      // bad row must not halt the sweep.
      const healthyEvent = await db
        .select({ settledLedgerId: meteredUsageEvents.settledLedgerId })
        .from(meteredUsageEvents)
        .where(eq(meteredUsageEvents.idempotencyKey, `${healthyRunId}:round-1:1:llm.chat`));
      expect(healthyEvent[0]?.settledLedgerId).toEqual(expect.any(String));
    } finally {
      await cleanup([accountId], [orphanRunId, healthyRunId], [userId, orphanUserId]);
    }
  });

  it("forward scope never sweeps an event inside the 1h safety-age floor, even though it's past the cutoff", async () => {
    const { userId, accountId } = await makeAccount("fresh");
    const runId = await makeRun(userId, "Too-fresh run");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId,
          userId,
          accountId,
          key: `${runId}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: TOO_FRESH,
        }),
      ]);

      const result = await reconcileOrphanedUsage(db, {
        scope: "forward",
        dryRun: false,
        forwardCutoffIso: TEST_CUTOFF_ISO,
      });
      expect(result.eligibleRunCount).toBe(0);
      expect(result.settledRunCount).toBe(0);

      const ev = await db
        .select({ settledLedgerId: meteredUsageEvents.settledLedgerId })
        .from(meteredUsageEvents)
        .where(eq(meteredUsageEvents.idempotencyKey, `${runId}:round-1:1:llm.chat`));
      expect(ev[0]?.settledLedgerId).toBeNull();
    } finally {
      await cleanup([accountId], [runId], [userId]);
    }
  });

  it("scope=forward only sweeps events on/after the cutoff; scope=historic only sweeps events before it", async () => {
    const { userId, accountId } = await makeAccount("split");
    const forwardRunId = await makeRun(userId, "Forward-scope run");
    const historicRunId = await makeRun(userId, "Historic-scope run");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId: forwardRunId,
          userId,
          accountId,
          key: `${forwardRunId}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: FORWARD_OLD,
        }),
        event({
          runId: historicRunId,
          userId,
          accountId,
          key: `${historicRunId}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: HISTORIC,
        }),
      ]);

      const forwardResult = await reconcileOrphanedUsage(db, {
        scope: "forward",
        dryRun: true,
        forwardCutoffIso: TEST_CUTOFF_ISO,
      });
      expect(forwardResult.eligibleRunCount).toBe(1);

      const historicResult = await reconcileOrphanedUsage(db, {
        scope: "historic",
        dryRun: true,
        forwardCutoffIso: TEST_CUTOFF_ISO,
      });
      expect(historicResult.eligibleRunCount).toBe(1);

      // Dry run never mutates either bucket.
      const events = await db
        .select({
          idempotencyKey: meteredUsageEvents.idempotencyKey,
          settledLedgerId: meteredUsageEvents.settledLedgerId,
        })
        .from(meteredUsageEvents)
        .where(eq(meteredUsageEvents.moeRunId, forwardRunId));
      expect(events[0]?.settledLedgerId).toBeNull();
    } finally {
      await cleanup([accountId], [forwardRunId, historicRunId], [userId]);
    }
  });

  it("dry-run totals are byte-identical to what a real settlement of the same events would charge", async () => {
    const { userId, accountId } = await makeAccount("parity");
    const runId = await makeRun(userId, "Dry-run parity");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId,
          userId,
          accountId,
          key: `${runId}:round-1:1:llm.chat`,
          providerCost: "0.083333",
          customerCost: "0.100000",
          createdAt: HISTORIC,
        }),
        event({
          runId,
          userId,
          accountId,
          key: `${runId}:round-1:2:llm.chat`,
          providerCost: "0.083333",
          customerCost: "0.100000",
          createdAt: HISTORIC,
        }),
      ]);

      // ceil-once at the $0.10 peg: ($0.10 + $0.10) / 0.10 = 2 → 2 credits.
      const dryRun = await reconcileOrphanedUsage(db, { scope: "historic", dryRun: true });
      expect(dryRun.totalCredits).toBe(2);
      expect(dryRun.totalCustomerCostUsd).toBeCloseTo(0.2, 6);

      const liveRun = await reconcileOrphanedUsage(db, {
        scope: "historic",
        dryRun: false,
        mode: "recover",
      });
      expect(liveRun.totalCredits).toBe(dryRun.totalCredits);
      expect(liveRun.totalCustomerCostUsd).toBeCloseTo(dryRun.totalCustomerCostUsd, 6);
    } finally {
      await cleanup([accountId], [runId], [userId]);
    }
  });

  it("2026-09-04: dry-run/live parity holds across MULTIPLE orphaned runs on the same account, carrying a remainder", async () => {
    // Two SEPARATE runs, same account, each costing $0.06 at the $0.10
    // peg (0.6 credit-fraction) — individually below one credit. Neither
    // run alone would cross the boundary, but the SECOND run's
    // settlement, chained after the first's carried ~0.6 remainder,
    // does: 0.6 + 0.6 = 1.2 → floors to 1. `estimateSettlement`'s
    // in-memory `simulatedPending` map exists specifically to predict
    // this WITHOUT writing to the account row during a dry run — this
    // pins that it actually does, and that a real settlement afterward
    // charges the identical total.
    const { userId, accountId } = await makeAccount("carry-parity");
    const runA = await makeRun(userId, "Carry parity run A");
    const runB = await makeRun(userId, "Carry parity run B");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId: runA,
          userId,
          accountId,
          key: `${runA}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: HISTORIC,
        }),
        event({
          runId: runB,
          userId,
          accountId,
          key: `${runB}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: HISTORIC,
        }),
      ]);

      const dryRun = await reconcileOrphanedUsage(db, { scope: "historic", dryRun: true });
      // Exactly one of the two runs crosses the boundary once the
      // simulated carry is applied — total is 1, not 0 and not 2.
      expect(dryRun.totalCredits).toBe(1);
      expect(dryRun.eligibleRunCount).toBe(2);

      const liveRun = await reconcileOrphanedUsage(db, {
        scope: "historic",
        dryRun: false,
        mode: "recover",
      });
      expect(liveRun.totalCredits).toBe(dryRun.totalCredits);
      expect(liveRun.settledRunCount).toBe(1);

      const [account] = await db
        .select({ balance: creditAccounts.balanceCredits })
        .from(creditAccounts)
        .where(eq(creditAccounts.id, accountId));
      expect(account?.balance).toBe(99);
    } finally {
      await cleanup([accountId], [runA, runB], [userId]);
    }
  });

  it("issue #14: a dry run that finds eligible events logs a line, not silence", async () => {
    const { userId, accountId } = await makeAccount("dry-run-log");
    const runId = await makeRun(userId, "Dry-run logging");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId,
          userId,
          accountId,
          key: `${runId}:round-1:1:llm.chat`,
          providerCost: "0.050000",
          customerCost: "0.060000",
          createdAt: HISTORIC,
        }),
      ]);

      const infoCalls: unknown[] = [];
      const warnCalls: unknown[] = [];
      const logger = {
        info: (obj: unknown) => infoCalls.push(obj),
        warn: (obj: unknown) => warnCalls.push(obj),
      };

      const result = await reconcileOrphanedUsage(db, { scope: "historic", dryRun: true }, logger);

      expect(result.eligibleRunCount).toBe(1);
      expect(warnCalls).toHaveLength(0);
      expect(infoCalls).toHaveLength(1);
      expect(infoCalls[0]).toMatchObject({
        event: "settlement_reconciler_dry_run",
        scope: "historic",
        eligibleRunCount: 1,
      });
    } finally {
      await cleanup([accountId], [runId], [userId]);
    }
  });

  it("issue #14: a dry run that finds nothing eligible stays silent, same as before", async () => {
    const infoCalls: unknown[] = [];
    const logger = { info: (obj: unknown) => infoCalls.push(obj) };

    // scope="forward" with a cutoff far in the future can never match a
    // real row (nothing is created after a future timestamp) — this stays
    // deterministically empty regardless of what other tests in this file
    // have inserted, without relying on strict cleanup ordering.
    const result = await reconcileOrphanedUsage(
      db,
      { scope: "forward", dryRun: true, forwardCutoffIso: "2099-01-01T00:00:00.000Z" },
      logger
    );

    expect(result.eligibleRunCount).toBe(0);
    expect(infoCalls).toHaveLength(0);
  });

  it("historic + mode=forgive marks events settled via a zero-value, auditable ledger entry — never a silent flag", async () => {
    const { userId, accountId } = await makeAccount("forgive");
    const runId = await makeRun(userId, "Forgive test run");
    try {
      await db.insert(meteredUsageEvents).values([
        event({
          runId,
          userId,
          accountId,
          key: `${runId}:round-1:1:llm.chat`,
          providerCost: "0.083333",
          customerCost: "0.100000",
          createdAt: HISTORIC,
        }),
      ]);

      const [before] = await db
        .select({ balance: creditAccounts.balanceCredits })
        .from(creditAccounts)
        .where(eq(creditAccounts.id, accountId));

      const result = await reconcileOrphanedUsage(db, {
        scope: "historic",
        dryRun: false,
        mode: "forgive",
      });
      expect(result.forgivenRunCount).toBe(1);
      expect(result.settledRunCount).toBe(0);

      const ev = await db
        .select({ settledLedgerId: meteredUsageEvents.settledLedgerId })
        .from(meteredUsageEvents)
        .where(eq(meteredUsageEvents.idempotencyKey, `${runId}:round-1:1:llm.chat`));
      expect(ev[0]?.settledLedgerId).toEqual(expect.any(String));

      const [ledgerRow] = await db
        .select({
          kind: creditLedger.kind,
          credits: creditLedger.credits,
          action: creditLedger.action,
          metadata: creditLedger.metadata,
        })
        .from(creditLedger)
        .where(eq(creditLedger.id, ev[0]!.settledLedgerId!));
      // The audit fact: zero credits charged, but a REAL, visible ledger row —
      // never rows quietly flagged with no ledger trace.
      expect(ledgerRow?.kind).toBe("adjustment");
      expect(ledgerRow?.credits).toBe(0);
      expect(ledgerRow?.action).toBe("moe_chat_forgiven");
      expect((ledgerRow?.metadata as { forgiven?: boolean } | null)?.forgiven).toBe(true);

      // Balance is genuinely unchanged — forgiveness never debits.
      const [after] = await db
        .select({ balance: creditAccounts.balanceCredits })
        .from(creditAccounts)
        .where(eq(creditAccounts.id, accountId));
      expect(after?.balance).toBe(before?.balance);
    } finally {
      await cleanup([accountId], [runId], [userId]);
    }
  });

  it("scope=historic, dryRun=false without a mode throws rather than silently defaulting", async () => {
    await expect(reconcileOrphanedUsage(db, { scope: "historic", dryRun: false })).rejects.toThrow(
      /explicit mode/
    );
  });
});

// Ungated: a pure format check, no DB needed — runs regardless of RUN.
describe("FORWARD_SWEEP_CUTOFF_ISO", () => {
  it("is a valid, parseable timestamp", () => {
    // Not date-range-asserted (that would make this test expire) — just a
    // guard that a future edit to the hand-maintained ISO string can't
    // silently become an Invalid Date, which would make every real
    // scope="forward" call (armed on a live cron) sweep nothing at all.
    expect(Number.isNaN(new Date(FORWARD_SWEEP_CUTOFF_ISO).getTime())).toBe(false);
  });
});
