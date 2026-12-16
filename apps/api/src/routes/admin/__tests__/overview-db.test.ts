// DB-backed: the Today page's queries against a real Postgres (skipped without DATABASE_URL; runs in CI's DB job).
// The totals are platform-wide and other suites share the database, so the assertions read this suite's own
// organization and person (by id) and treat the platform totals as lower bounds.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../../db/index.js";
import { usdInrRate } from "../payments.js";
import {
  askedAQuestion,
  fetchDailyAiCost,
  fetchNeedsYou,
  fetchOverviewCounts,
  fetchOverviewTotals,
  fetchTopOrgs,
  fetchTopUsers,
  fetchUsage,
} from "../overview.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /admin/overview queries (Today page)", () => {
  // Namespace 'a2d0' (A2 Today) so the fixtures never collide with other suites'.
  const orgId = "00000000-0000-0000-a2d0-000000000001";
  const userId = "00000000-0000-0000-a2d0-000000000002";
  const wsId = "00000000-0000-0000-a2d0-000000000003";
  const runDone = "00000000-0000-0000-a2d0-000000000011";
  const runErrored = "00000000-0000-0000-a2d0-000000000012";
  const runStopped = "00000000-0000-0000-a2d0-000000000013";
  const runOld = "00000000-0000-0000-a2d0-000000000014";
  const fileJobId = "00000000-0000-0000-a2d0-000000000021";
  const fileJobDone = "00000000-0000-0000-a2d0-000000000022";
  // A second person who signed up in the window but whose only question sits in a chat copied in from before.
  const quietUserId = "00000000-0000-0000-a2d0-000000000004";
  const runCopied = "00000000-0000-0000-a2d0-000000000015";
  const msgAsked = "00000000-0000-0000-a2d0-000000000031";
  const msgCopied = "00000000-0000-0000-a2d0-000000000032";
  const keys = ["a2d0-with-org", "a2d0-via-workspace", "a2d0-old"];

  let migrator: ReturnType<typeof postgres>;
  let adminDb: Database;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    adminDb = drizzle(migrator) as unknown as Database;

    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_org_a2d0', 'Today Org A2D0')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'today-a2d0@rls.test', 'Today A2D0', 'clerk_u_a2d0')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${quietUserId}, 'today-a2d0-quiet@rls.test', 'Quiet A2D0', 'clerk_u_a2d0_quiet')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'today ws', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    // Three chats in the window (one done, one errored, one stopped) and one from 40 days ago.
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at) VALUES
        (${runDone}, ${wsId}, ${userId}, 'done', 'completed', now()),
        (${runErrored}, ${wsId}, ${userId}, 'errored', 'errored', now()),
        (${runStopped}, ${wsId}, ${userId}, 'stopped', 'aborted', now()),
        (${runOld}, ${wsId}, ${userId}, 'old', 'completed', now() - interval '40 days'),
        (${runCopied}, ${wsId}, ${quietUserId}, 'copied', 'completed', now() - interval '40 days')
      ON CONFLICT (id) DO NOTHING`;
    // The first person asked a question today; the quiet one's only question was written 40 days ago and copied in.
    await migrator`
      INSERT INTO moe_messages (id, run_id, role, sequence_num, created_at) VALUES
        (${msgAsked}, ${runDone}, 'user', 1, now()),
        (${msgCopied}, ${runCopied}, 'user', 1, now() - interval '40 days')
      ON CONFLICT (id) DO NOTHING`;
    // One event carries org_id; one has none and reaches the org through its workspace; one is out of window.
    await migrator`
      INSERT INTO metered_usage_events
        (idempotency_key, user_id, org_id, workspace_id, moe_run_id, provider, operation,
         provider_cost_usd, customer_cost_usd, margin_pct, credit_value_usd, created_at)
      VALUES
        (${keys[0]}, ${userId}, ${orgId}, ${wsId}, ${runDone}, 'test', 'x', 50000, 60000, 0, 0, now()),
        (${keys[1]}, ${userId}, NULL, ${wsId}, ${runDone}, 'test', 'x', 40000, 0, 0, 0, now()),
        (${keys[2]}, ${userId}, ${orgId}, ${wsId}, ${runOld}, 'test', 'x', 7, 7, 0, 0, now() - interval '40 days')
      ON CONFLICT (idempotency_key) DO NOTHING`;
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status)
      VALUES (${fileJobId}, 'job', ${wsId}, ${userId}, ${runErrored}, 'docx', 'failed')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, finished_at)
      VALUES (${fileJobDone}, 'job', ${wsId}, ${userId}, ${runDone}, 'pptx', 'done', now())
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO credit_accounts (owner_type, owner_id) VALUES ('user', ${userId})
      ON CONFLICT DO NOTHING`;
    const [account] = await migrator<{ id: string }[]>`
      SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await migrator`
      INSERT INTO payments (user_id, account_id, kind, credits, amount_minor, currency, status)
      VALUES
        (${userId}, ${account!.id}, 'topup', 10, 500, 'USD', 'failed'),
        (${userId}, ${account!.id}, 'topup', 10, 1234, 'USD', 'paid'),
        (${userId}, ${account!.id}, 'topup', 10, 8300, 'INR', 'paid')`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM metered_usage_events WHERE idempotency_key IN ${migrator(keys)}`;
    await migrator`DELETE FROM file_jobs WHERE id IN ${migrator([fileJobId, fileJobDone])}`;
    await migrator`DELETE FROM payments WHERE user_id = ${userId}`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id = ${userId}`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN ${migrator([userId, quietUserId])}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
  });

  it("top organizations: chats through workspaces, cost from org_id or the workspace, window respected", async () => {
    const rows = await fetchTopOrgs(adminDb, 30);
    const org = rows.find((r) => r.orgId === orgId);
    expect(org).toEqual({
      orgId,
      name: "Today Org A2D0",
      isPersonal: false,
      chats: 3, // the 40-day-old chat is outside the window
      aiCostUsd: 90000, // 50000 with org_id + 40000 reached through the workspace
      chargedUsd: 60000,
    });
  });

  it("top people: chats and cost per person", async () => {
    const rows = await fetchTopUsers(adminDb, 30);
    expect(rows.find((r) => r.userId === userId)).toMatchObject({
      email: "today-a2d0@rls.test",
      name: "Today A2D0",
      chats: 3,
      aiCostUsd: 90000,
      chargedUsd: 60000,
    });
  });

  it("totals and counts include this suite's chats, cost and person", async () => {
    const totals = await fetchOverviewTotals(adminDb, 7);
    expect(totals.chats).toBeGreaterThanOrEqual(3);
    expect(totals.aiCostUsd).toBeGreaterThanOrEqual(90000);
    expect(totals.chargedUsd).toBeGreaterThanOrEqual(60000);
    const counts = await fetchOverviewCounts(adminDb, 7);
    expect(counts.activeUsers).toBeGreaterThanOrEqual(1);
  });

  it("daily AI cost: one point per day, oldest first, ending today (UTC)", async () => {
    const series = await fetchDailyAiCost(adminDb, 7);
    expect(series).toHaveLength(7);
    const dates = series.map((p) => p.date);
    expect([...dates].sort()).toEqual(dates);
    expect(dates.at(-1)).toBe(new Date().toISOString().slice(0, 10));
    expect(series.at(-1)!.aiCostUsd).toBeGreaterThanOrEqual(90000);
  });

  it("how it's used: a sign-up counts as asking only for a question of their own after joining", async () => {
    const rows = (await adminDb.execute(sql`
      SELECT u.id, ${askedAQuestion(sql`u.id`, sql`u.created_at::timestamptz`)} AS asked
      FROM users u
      WHERE u.id IN (${userId}, ${quietUserId})
    `)) as unknown as Array<{ id: string; asked: boolean }>;
    const asked = Object.fromEntries(rows.map((r) => [r.id, r.asked]));
    expect(asked).toEqual({ [userId]: true, [quietUserId]: false });

    const usage = await fetchUsage(adminDb, 7);
    expect(usage.signups).toBeGreaterThanOrEqual(2);
    expect(usage.signupsAsked).toBeGreaterThanOrEqual(1);
    expect(usage.signupsAsked).toBeLessThanOrEqual(usage.signups);
    // The done deck counts; the failed docx does not.
    expect(usage.filesMade).toBeGreaterThanOrEqual(1);
    expect(usage.filesByFormat.find((f) => f.format === "pptx")?.count).toBeGreaterThanOrEqual(1);
    expect(usage.filesMade).toBe(usage.filesByFormat.reduce((n, f) => n + f.count, 0));
    // Two paid top-ups ($12.34, and ₹83 at the disclosed rate); the failed one is not money added.
    expect(usage.topUps).toBeGreaterThanOrEqual(2);
    expect(usage.rupeeTopUps).toBeGreaterThanOrEqual(1);
    expect(usage.usdInrRate).toBe(usdInrRate());
    expect(usage.topUpsUsd).toBeGreaterThanOrEqual(12.34 + 83 / usdInrRate() - 0.01);

    expect(usage.daily).toHaveLength(7);
    const today = usage.daily.at(-1)!;
    expect(today.date).toBe(new Date().toISOString().slice(0, 10));
    expect(today.signups).toBeGreaterThanOrEqual(2);
    expect(today.filesMade).toBeGreaterThanOrEqual(1);
    expect(today.topUps).toBeGreaterThanOrEqual(2);
  });

  it("needs you: errored and stopped chats, failed payments, failed file builds", async () => {
    const needs = await fetchNeedsYou(adminDb, 7);
    expect(needs.failedChats.errored).toBeGreaterThanOrEqual(1);
    expect(needs.failedChats.stopped).toBeGreaterThanOrEqual(1);
    expect(needs.failedChats.latestRunId).not.toBeNull();
    expect(needs.failedPayments.count).toBeGreaterThanOrEqual(1);
    expect(needs.failedFileBuilds.count).toBeGreaterThanOrEqual(1);
    expect(needs.spendAlerts.lineUsd).toBeGreaterThan(0);
    // This suite's person is not a team account, so the team spend line never lists them.
    expect(needs.spendAlerts.over.map((o) => o.userId)).not.toContain(userId);
  });
});
