/**
 * Scoping substrate RLS (redesign PR-3, migration 0087) — moe_run_plans +
 * moe_run_plan_stages.
 *
 * Same posture as moe_runs / moe_run_spawn_artifacts: workspace members only
 * (migration 0130 removed the org-matched branch); a stranger sees nothing; a
 * write into a workspace you are not a member of is rejected. Stages inherit visibility through their parent plan,
 * so the plan denial applies transitively.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { withRLS } from "../with-rls.js";
import type { Database } from "../index.js";
import { pgErrorCode } from "../pg-error.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe_run_plans + moe_run_plan_stages RLS (0087)", () => {
  const orgXId = "00000000-0000-0000-0000-000000870a01";
  const orgYId = "00000000-0000-0000-0000-000000870a02";
  const userXId = "00000000-0000-0000-0000-000000870a03"; // member of wsX
  const userYId = "00000000-0000-0000-0000-000000870a04"; // org-matched to X, not a member
  const wsXId = "00000000-0000-0000-0000-000000870a05";
  const wsYId = "00000000-0000-0000-0000-000000870a06";
  const runXId = "00000000-0000-0000-0000-000000870a07";
  const runYId = "00000000-0000-0000-0000-000000870a08";
  const planXId = "00000000-0000-0000-0000-000000870a09";
  const planYId = "00000000-0000-0000-0000-000000870a0a";
  const stageXId = "00000000-0000-0000-0000-000000870a0b";
  const stageYId = "00000000-0000-0000-0000-000000870a0c";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES
      (${orgXId}, 'clerk_870a01', 'Org 870-X'),
      (${orgYId}, 'clerk_870a02', 'Org 870-Y') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${userXId}, 'u870a03@rls.test', 'U 870 X', 'clerk_u_870a03'),
      (${userYId}, 'u870a04@rls.test', 'U 870 Y', 'clerk_u_870a04') ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${wsXId}, 'WS 870 X', ${userXId}, ${orgXId}),
      (${wsYId}, 'WS 870 Y', ${userYId}, ${orgYId}) ON CONFLICT (id) DO NOTHING`;
    // userX is a member of wsX; userY is a member of wsY. userY is ALSO
    // org-matched to org X (its active org in the read below), exercising
    // the org-match path.
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${wsXId}, ${userXId}, 'owner'),
      (${wsYId}, ${userYId}, 'owner') ON CONFLICT DO NOTHING`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
      (${runXId}, ${wsXId}, ${userXId}, 'X run'),
      (${runYId}, ${wsYId}, ${userYId}, 'Y run') ON CONFLICT (id) DO NOTHING`;
    await migrator`INSERT INTO moe_run_plans (id, run_id, workspace_id, user_id, status, proposal) VALUES
      (${planXId}, ${runXId}, ${wsXId}, ${userXId}, 'proposed', '{}'::jsonb),
      (${planYId}, ${runYId}, ${wsYId}, ${userYId}, 'proposed', '{}'::jsonb)`;
    await migrator`INSERT INTO moe_run_plan_stages
      (id, plan_id, stage_index, title, quote_credits, max_rounds, search_budget) VALUES
      (${stageXId}, ${planXId}, 0, 'X stage', 5, 6, 8),
      (${stageYId}, ${planYId}, 0, 'Y stage', 5, 6, 8)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_run_plan_stages WHERE plan_id IN (${planXId}, ${planYId})`;
    await migrator`DELETE FROM moe_run_plans WHERE id IN (${planXId}, ${planYId})`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${runXId}, ${runYId})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM users WHERE id IN (${userXId}, ${userYId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgXId}, ${orgYId})`;
    await migrator.end();
    await runtime.end();
  });

  it("runtime role sees no plans/stages without session vars", async () => {
    const [{ p }] =
      (await runtime`SELECT count(*)::int AS p FROM moe_run_plans`) as unknown as Array<{
        p: number;
      }>;
    const [{ s }] =
      (await runtime`SELECT count(*)::int AS s FROM moe_run_plan_stages`) as unknown as Array<{
        s: number;
      }>;
    expect(p).toBe(0);
    expect(s).toBe(0);
  });

  it("member (userX) sees their own plan + stage, not the other tenant's", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { plans, stages } = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => ({
      plans: (await tx.execute(sql`SELECT id FROM moe_run_plans`)) as unknown as Array<{
        id: string;
      }>,
      stages: (await tx.execute(sql`SELECT id FROM moe_run_plan_stages`)) as unknown as Array<{
        id: string;
      }>,
    }));
    const planIds = plans.map((r) => r.id);
    const stageIds = stages.map((r) => r.id);
    expect(planIds).toContain(planXId);
    expect(planIds).not.toContain(planYId);
    expect(stageIds).toContain(stageXId);
    expect(stageIds).not.toContain(stageYId);
  });

  it("org-matched non-member (userY active in org X) can NOT read org X's plan (members only, 0130)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const planIds = await withRLS(db, { userId: userYId, orgId: orgXId }, async (tx) => {
      const rows = (await tx.execute(sql`SELECT id FROM moe_run_plans`)) as unknown as Array<{
        id: string;
      }>;
      return rows.map((r) => r.id);
    });
    expect(planIds).not.toContain(planXId);
  });

  it("stranger (random user + org) sees zero plans/stages", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { plans, stages } = await withRLS(
      db,
      {
        userId: "00000000-0000-0000-0000-000000870aff",
        orgId: "00000000-0000-0000-0000-000000870afe",
      },
      async (tx) => ({
        plans: (await tx.execute(sql`SELECT id FROM moe_run_plans`)) as unknown as unknown[],
        stages: (await tx.execute(sql`SELECT id FROM moe_run_plan_stages`)) as unknown as unknown[],
      })
    );
    expect(plans).toHaveLength(0);
    expect(stages).toHaveLength(0);
  });

  it("cross-org plan INSERT is rejected by WITH CHECK (42501)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
        await tx.execute(sql`
          INSERT INTO moe_run_plans (run_id, workspace_id, user_id, status, proposal)
          VALUES (${runYId}, ${wsYId}, ${userXId}, 'proposed', '{}'::jsonb)
        `);
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).not.toBeNull();
    expect(pgErrorCode(thrown)).toBe("42501");
  });
});
