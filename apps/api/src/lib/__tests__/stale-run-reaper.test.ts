import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { moeRuns } from "../../db/schema.js";
import { reapStaleRuns, STALE_RUN_REAP_MINUTES } from "../stale-run-reaper.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Stale-run reaper (run-lifecycle hardening, PR-2).
 *
 * The cutoff is computed in SQL from NOW(), so the test controls "age" by
 * back-dating each row's last_message_at rather than by mocking a clock.
 */
describe.runIf(RUN)("reapStaleRuns", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const clerkId = `reaper_${Math.random().toString(36).slice(2, 10)}`;

  // Four runs exercising every branch of the cutoff.
  const staleRunning = randomUUID(); // running + old  → reaped
  const freshRunning = randomUUID(); // running + recent → kept (a healthy in-flight run)
  const staleCompleted = randomUUID(); // completed + old → kept (already terminal)
  const staleErrored = randomUUID(); // errored + old → kept (already terminal)

  async function statusOf(id: string): Promise<string> {
    const [row] = await db
      .select({ status: moeRuns.status })
      .from(moeRuns)
      .where(eq(moeRuns.id, id));
    return row!.status;
  }

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Reaper Test', ${clerkId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Reaper Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Reaper WS', ${userId}, ${orgId})`;

    const OLD = `NOW() - make_interval(mins => ${STALE_RUN_REAP_MINUTES + 5})`;
    const RECENT = `NOW() - make_interval(mins => 1)`;
    // Back-date last_message_at directly so the SQL cutoff sees the age.
    await migrator.unsafe(
      `INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at) VALUES
        ('${staleRunning}', '${workspaceId}', '${userId}', 'stale running', 'running', ${OLD}),
        ('${freshRunning}', '${workspaceId}', '${userId}', 'fresh running', 'running', ${RECENT}),
        ('${staleCompleted}', '${workspaceId}', '${userId}', 'stale completed', 'completed', ${OLD}),
        ('${staleErrored}', '${workspaceId}', '${userId}', 'stale errored', 'errored', ${OLD})`
    );
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${workspaceId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("dry-run counts only the stale running rows and mutates nothing", async () => {
    const res = await reapStaleRuns(db, { dryRun: true });
    expect(res.dryRun).toBe(true);
    expect(res.reaped).toBeGreaterThanOrEqual(1);
    // Still running after a dry-run.
    expect(await statusOf(staleRunning)).toBe("running");
  });

  it("reaps ONLY the stale running row (fresh + already-terminal rows untouched)", async () => {
    const res = await reapStaleRuns(db);
    expect(res.dryRun).toBe(false);
    expect(res.reaped).toBeGreaterThanOrEqual(1);

    expect(await statusOf(staleRunning)).toBe("errored"); // reaped
    expect(await statusOf(freshRunning)).toBe("running"); // healthy in-flight — kept
    expect(await statusOf(staleCompleted)).toBe("completed"); // terminal — kept
    expect(await statusOf(staleErrored)).toBe("errored"); // terminal — kept
  });

  it("stamps a stop reason + error message on the reaped row", async () => {
    const [row] = await db
      .select({ stopReason: moeRuns.stopReason, errorMessage: moeRuns.errorMessage })
      .from(moeRuns)
      .where(eq(moeRuns.id, staleRunning));
    expect(row!.stopReason).toBe("reaped_orphan");
    expect(row!.errorMessage).toMatch(/interrupted/i);
  });

  it("is idempotent — a second sweep reaps nothing (the row is now terminal)", async () => {
    const res = await reapStaleRuns(db);
    expect(res.reaped).toBe(0);
  });
});

/**
 * C11 — a scoping plan wedged 'executing' after its run went terminal (a crash
 * between startStage and completeStage) is recovered to a resumable checkpoint:
 * the running stage → stopped, the plan → paused, so the next approve resumes
 * the parked stage. A 'paused'/'proposed' plan under a terminal run is the
 * NORMAL inter-turn rest state and must NEVER be reaped.
 */
describe.runIf(RUN)("reapStaleRuns — wedged scoping plans (C11)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const userId = randomUUID();
  const orgId = randomUUID();
  const workspaceId = randomUUID();
  const clerkId = `reaperplan_${Math.random().toString(36).slice(2, 10)}`;

  // A wedged run: terminal + a plan stuck 'executing' with a 'running' stage.
  const wedgedRun = randomUUID();
  const wedgedPlan = randomUUID();
  const wedgedStage = randomUUID();
  // A healthy rest state: completed run + a 'paused' plan (normal between turns).
  const healthyRun = randomUUID();
  const healthyPlan = randomUUID();
  const healthyStage = randomUUID();

  async function planStatus(id: string): Promise<string> {
    const [r] = await migrator`SELECT status FROM moe_run_plans WHERE id = ${id}`;
    return r!.status as string;
  }
  async function stageStatus(id: string): Promise<string> {
    const [r] = await migrator`SELECT status FROM moe_run_plan_stages WHERE id = ${id}`;
    return r!.status as string;
  }

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkId}@test.local`}, 'Plan Reaper', ${clerkId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, is_personal)
      VALUES (${orgId}, ${`org_${clerkId}`}, 'Plan Reaper Org', true)`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${workspaceId}, 'Plan Reaper WS', ${userId}, ${orgId})`;

    // Both runs are already terminal + old; the plan-reaper keys off the PLAN's
    // updated_at, back-dated here so the 15-min cutoff sees the wedge.
    const OLD = `NOW() - make_interval(mins => ${STALE_RUN_REAP_MINUTES + 5})`;
    await migrator.unsafe(
      `INSERT INTO moe_runs (id, workspace_id, user_id, title, status, last_message_at) VALUES
        ('${wedgedRun}', '${workspaceId}', '${userId}', 'wedged', 'errored', ${OLD}),
        ('${healthyRun}', '${workspaceId}', '${userId}', 'healthy', 'completed', ${OLD})`
    );
    await migrator.unsafe(
      `INSERT INTO moe_run_plans (id, run_id, workspace_id, user_id, status, proposal, current_stage_index, updated_at) VALUES
        ('${wedgedPlan}', '${wedgedRun}', '${workspaceId}', '${userId}', 'executing', '{"findings":[],"gaps":[],"stages":[]}'::jsonb, 0, ${OLD}),
        ('${healthyPlan}', '${healthyRun}', '${workspaceId}', '${userId}', 'paused', '{"findings":[],"gaps":[],"stages":[]}'::jsonb, 1, ${OLD})`
    );
    await migrator`INSERT INTO moe_run_plan_stages
        (id, plan_id, stage_index, title, objective, status, quote_credits, max_rounds, search_budget)
      VALUES
        (${wedgedStage}, ${wedgedPlan}, 0, 'Wedged stage', 'o', 'running', 5, 4, 3),
        (${healthyStage}, ${healthyPlan}, 0, 'Done stage', 'o', 'completed', 5, 4, 3)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_run_plan_stages WHERE plan_id IN (${wedgedPlan}, ${healthyPlan})`;
    await migrator`DELETE FROM moe_run_plans WHERE workspace_id = ${workspaceId}`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${workspaceId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator.end();
  });

  it("dry-run counts the wedged plan and mutates nothing", async () => {
    const res = await reapStaleRuns(db, { dryRun: true });
    expect(res.reapedPlans).toBeGreaterThanOrEqual(1);
    expect(await planStatus(wedgedPlan)).toBe("executing"); // untouched by dry-run
  });

  it("recovers a wedged 'executing' plan to paused + stops its running stage", async () => {
    const res = await reapStaleRuns(db);
    expect(res.reapedPlans).toBeGreaterThanOrEqual(1);
    expect(await planStatus(wedgedPlan)).toBe("paused");
    expect(await stageStatus(wedgedStage)).toBe("stopped");
  });

  it("never touches a healthy paused plan (the normal inter-turn rest state)", async () => {
    expect(await planStatus(healthyPlan)).toBe("paused");
    expect(await stageStatus(healthyStage)).toBe("completed");
  });

  it("is idempotent — a second sweep recovers nothing (the plan is now paused)", async () => {
    const res = await reapStaleRuns(db);
    expect(res.reapedPlans).toBe(0);
  });
});
