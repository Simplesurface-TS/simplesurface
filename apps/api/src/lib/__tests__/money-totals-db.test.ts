/**
 * Money M2: balances, totals and asks from the ledger, to the cent.
 *   - GET /user/credits: four turns of 2, 2, 4 and 4¢ take exactly 12¢ off the balance (the carried part of a credit
 *     included), and the "starting / added" split adds up to it.
 *   - spent_usd (the "this chat" footer and History): the run's charged turns and filing, plus its file and workflow
 *     jobs, at their exact amounts.
 *   - The owner's spend table: one question is one ask (an answer with its voice re-flow and correction round, a failed
 *     try and its retry), one failed file job with its outcome line is one ask; rows written before asks were named
 *     still count one per charge.
 *
 * The events are written at exact customer costs and settled through the real settlement (floor-and-carry), so every
 * figure is checked against its own ledger arithmetic. DB-backed (CI's db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../db/index.js";
import { meteredUsageEvents } from "../../db/schema.js";
import { settleStandaloneUsageBatch, settleUsageForRun } from "../credits/metered-usage.js";
import { workspaceSpendThisMonth } from "../credits/payer.js";
import clerkAuthPlugin from "../../plugins/clerk-auth.js";
import userUsageRoutes from "../../routes/user-usage/index.js";
import moeRunsRoutes from "../../routes/workspaces/moe-runs.js";
import type { AuthUser } from "../../plugins/clerk-auth.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("money M2: balances, totals and asks from the ledger", () => {
  const m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(m) as unknown as Database;
  const runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });

  const tag = `money_m2_${Math.random().toString(36).slice(2, 10)}`;
  const userId = randomUUID();
  const clerkUserId = `clerk_${tag}`;
  const orgId = randomUUID();
  const clerkOrgId = `org_${tag}`;
  const workspaceId = randomUUID();
  const accountId = randomUUID();
  const runId = randomUUID();
  const fileJobId = randomUUID();
  const workflowJobId = randomUUID();
  const filingId = randomUUID();

  let runsApp: FastifyInstance;
  let runsUrl = "";

  beforeAll(async () => {
    await m`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${tag}@test.local`}, 'Money M2', ${clerkUserId})`;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${clerkOrgId}, 'Money M2 Org', true)`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Money M2 WS', ${userId}, ${orgId})`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES (${workspaceId}, ${userId}, 'owner') ON CONFLICT DO NOTHING`;
    // $2.00 to start: 50¢ of it the plan's (bundle), $1.50 added (top-ups).
    await m`INSERT INTO credit_accounts
      (id, owner_type, owner_id, plan, balance_credits, bundle_balance_credits, topup_balance_credits,
       lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'payg', 20, 5, 15, 20)`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at)
      VALUES (${runId}, ${workspaceId}, ${userId}, 'Money M2 chat', 'completed', NOW())`;

    runsApp = Fastify({ logger: false });
    runsApp.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    runsApp.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
    await runsApp.register(clerkAuthPlugin, {});
    await runsApp.register(moeRunsRoutes);
    await runsApp.listen({ port: 0, host: "127.0.0.1" });
    runsUrl = `http://127.0.0.1:${(runsApp.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await runsApp?.close();
    await m`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await m`DELETE FROM metered_usage_events WHERE user_id = ${userId}`;
    await m`DELETE FROM file_jobs WHERE thread_id = ${runId}`;
    await m`DELETE FROM workflow_jobs WHERE thread_id = ${runId}`;
    await m`DELETE FROM moe_runs WHERE id = ${runId}`;
    await m`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${workspaceId}`;
    await m`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m.end();
    await runtime.end();
  });

  /** One charged event at an exact customer cost, then settled on its own (one ledger row). */
  async function charge(o: {
    usd: number;
    ask?: string;
    onRun?: boolean;
    operation?: string;
  }): Promise<void> {
    const key = `${tag}:${randomUUID()}`;
    await db.insert(meteredUsageEvents).values({
      idempotencyKey: key,
      userId,
      workspaceId,
      accountId,
      moeRunId: o.onRun === false ? null : runId,
      provider: "together",
      operation: o.operation ?? "llm.chat",
      providerCostUsd: (o.usd / 1.2).toFixed(6),
      customerCostUsd: o.usd.toFixed(6),
      creditsCharged: 0,
      marginPct: "20.0000",
      creditValueUsd: "0.100000",
      status: "succeeded",
      billable: true,
      metadata: o.ask ? { ask: o.ask } : {},
    });
    if (o.onRun === false) {
      await settleStandaloneUsageBatch(db, {
        idempotencyKeys: [key],
        userId,
        action: "make_file",
        description: "Money M2 work",
      });
    } else {
      await settleUsageForRun(db, { moeRunId: runId, userId, idempotencyKeys: [key] });
    }
  }

  async function credits(): Promise<Record<string, unknown>> {
    const app = Fastify({ logger: false });
    app.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
    app.decorate("authenticate", async (request) => {
      request.authUser = {
        id: userId,
        clerkUserId,
        email: `${tag}@test.local`,
        displayName: null,
        activeOrgId: orgId,
        activeClerkOrgId: clerkOrgId,
      } as AuthUser;
    });
    await app.register(userUsageRoutes);
    const res = await app.inject({ method: "GET", url: "/user/credits" });
    await app.close();
    expect(res.statusCode).toBe(200);
    return res.json() as Record<string, unknown>;
  }

  const turn = (n: number) => `${runId}:turn-${n}`;

  it("four turns of 2, 2, 4 and 4¢ take exactly 12¢ off the balance, the carried part included", async () => {
    expect(await credits()).toMatchObject({ balanceUsd: 2, bundleUsd: 0.5, topupUsd: 1.5 });
    await charge({ usd: 0.02, ask: turn(1) });
    await charge({ usd: 0.02, ask: turn(2) });
    // Turn 3 failed once (1¢, charged), then its retry answered (3¢): one question.
    await charge({ usd: 0.01, ask: turn(3) });
    await charge({ usd: 0.03, ask: turn(3) });
    // Turn 4: the answer (2¢), then the voice's re-flow (1¢) and the correction round (1¢), each settled on its own.
    await charge({ usd: 0.02, ask: turn(4) });
    await charge({ usd: 0.01, ask: turn(4) });
    await charge({ usd: 0.01, ask: turn(4) });

    // The ledger debited one whole credit and carries 0.2 of the next one: the balance still moved by 12¢, not 10¢.
    const [acct] = await m<{ balance_credits: number; pending: string }[]>`
      SELECT balance_credits, pending_credit_fraction::text AS pending
        FROM credit_accounts WHERE id = ${accountId}`;
    expect(acct?.balance_credits).toBe(19);
    expect(Number(acct?.pending)).toBeCloseTo(0.2, 9);

    const body = await credits();
    expect(body.balanceUsd).toBe(1.88);
    // The carried part comes off the bundle first, as a debit draws: 50¢ − 10¢ − 2¢ = 38¢; the $1.50 added is whole.
    expect(body.bundleUsd).toBe(0.38);
    expect(body.topupUsd).toBe(1.5);
    expect(body.charged).toBe(true);
    expect((body.lines as Record<string, string>).not_charged).toBe("not charged");
    expect(body.balance).toBe(19);
  });

  // Billing's Recent list, one row per ask, each at the summed exact cost of the ledger rows that settled it: the
  // charges the ledger carried below a whole credit (debits of 0 credits) still add up to 4¢, 4¢, 2¢, 2¢. Turn 4's
  // answer, voice re-flow and correction round (2¢ + 1¢ + 1¢) and turn 3's failed try and retry (1¢ + 3¢) are one
  // ask each (the same single `metadata.asks` entry), so they read as one row.
  it("recent: one row per ask at its summed cost, newest first, labelled by its ask", async () => {
    const recent = (await credits()).recent as Array<{ what: string; usd: number }>;
    expect(recent.slice(0, 4)).toEqual(
      [-0.04, -0.04, -0.02, -0.02].map((usd) => ({
        at: expect.any(String),
        what: "answer",
        usd,
        title: null,
        by: null,
      }))
    );
  });

  it("spent_usd: the run's charged turns and filing plus its file and workflow jobs, exactly", async () => {
    // A filing on this chat (3¢), charged on the run.
    await charge({ usd: 0.03, ask: `${runId}:filing:${filingId}` });
    // A file job on this chat: its own charge and its failed outcome line (19¢ together), and a workflow job (5¢).
    // Their events are not on the run; the job rows say what they charged.
    await charge({ usd: 0.15, ask: `file-job:${fileJobId}`, onRun: false });
    await charge({ usd: 0.04, ask: `file-job:${fileJobId}`, onRun: false });
    await charge({ usd: 0.05, ask: `workflow-job:${workflowJobId}`, onRun: false });
    await m`INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, charged_usd)
      VALUES (${fileJobId}, 'job', ${workspaceId}, ${userId}, ${runId}, 'pptx', 'failed', 0.19)`;
    await m`INSERT INTO workflow_jobs (id, workspace_id, user_id, thread_id, workflow_id, status, charged_usd)
      VALUES (${workflowJobId}, ${workspaceId}, ${userId}, ${runId}, 'deep-dive', 'stopped', 0.05)`;
    // Never counted: a cost row that charged nothing, and one not settled yet.
    await db.insert(meteredUsageEvents).values([
      {
        idempotencyKey: `${tag}:free`,
        userId,
        workspaceId,
        accountId,
        moeRunId: runId,
        provider: "together",
        operation: "llm.chat",
        marginPct: "20.0000",
        creditValueUsd: "0.100000",
        providerCostUsd: "0.500000",
        customerCostUsd: "0.000000",
        status: "succeeded",
        billable: false,
        freeReason: "internal",
      },
      {
        idempotencyKey: `${tag}:unsettled`,
        userId,
        workspaceId,
        accountId,
        moeRunId: runId,
        provider: "together",
        operation: "llm.chat",
        marginPct: "20.0000",
        creditValueUsd: "0.100000",
        providerCostUsd: "0.500000",
        customerCostUsd: "0.600000",
        status: "pending",
        billable: true,
      },
    ]);

    const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
    const list = (await (
      await fetch(`${runsUrl}/workspaces/${workspaceId}/moe/runs`, { headers })
    ).json()) as { runs: Array<{ id: string; spent_usd: number }> };
    const detail = (await (
      await fetch(`${runsUrl}/workspaces/${workspaceId}/moe/runs/${runId}`, { headers })
    ).json()) as { run: { spent_usd: number } };
    // 12¢ of turns + 3¢ filing + 19¢ file job + 5¢ workflow job.
    expect(list.runs.find((r) => r.id === runId)?.spent_usd).toBe(0.39);
    expect(detail.run.spent_usd).toBe(0.39);

    // Every charge came off the balance at its exact amount: $2.00 − 39¢.
    expect((await credits()).balanceUsd).toBe(1.61);
  });

  it("asks: one question is one ask; a failed job with its outcome line is one; old rows count per charge", async () => {
    // Two charges from before asks were named: each its own ask, as before.
    await charge({ usd: 0.01, operation: "llm.old" });
    await charge({ usd: 0.01, operation: "llm.old" });
    const spend = await workspaceSpendThisMonth(
      { adminDb: db as unknown as FastifyInstance["adminDb"] },
      { workspaceId, ownerId: userId, orgId }
    );
    const me = spend.people.find((p) => p.userId === userId);
    // turn-1, turn-2, turn-3 (failed try + retry), turn-4 (answer + re-flow + correction), the filing, the file job
    // (charge + outcome), the workflow job: 7; plus the two old rows: 9. Ledger rows: 14.
    expect(me?.asks).toBe(9);
    expect(me?.usd).toBe(0.41);
  });
});
