// Sprint 8 — RLS enforcement tests for moe_runs + moe_messages.
//
// Mirrors the Sprint 7.x patterns: migrator seeds cross-tenant
// fixtures, runtime role asserts policy enforcement. Two attack
// shapes covered:
//   - Cross-user:     user X reads user Y's run in workspace they
//                     don't belong to. Policy must deny.
//   - Cross-workspace: user X is a member of WS A, attempts to
//                     read a run in WS B (same org or different).
//   - Messages:       messages policy gates on run access, so the
//                     same denials apply transitively.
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
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe_runs + moe_messages RLS", () => {
  const orgXId = "00000000-0000-0000-0000-0000000008b1";
  const orgYId = "00000000-0000-0000-0000-0000000008b2";
  const userXId = "00000000-0000-0000-0000-0000000008b3";
  const userYId = "00000000-0000-0000-0000-0000000008b4";
  const wsXId = "00000000-0000-0000-0000-0000000008b5";
  const wsYId = "00000000-0000-0000-0000-0000000008b6";
  const runXId = "00000000-0000-0000-0000-0000000008b7";
  const runYId = "00000000-0000-0000-0000-0000000008b8";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgXId}, 'clerk_8b1', 'Org 8B-X'),
        (${orgYId}, 'clerk_8b2', 'Org 8B-Y')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userXId}, 'u8b3@rls.test', 'U 8B3', 'clerk_u_8b3'),
        (${userYId}, 'u8b4@rls.test', 'U 8B4', 'clerk_u_8b4')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsXId}, 'WS X', ${userXId}, ${orgXId}),
        (${wsYId}, 'WS Y', ${userYId}, ${orgYId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsXId}, ${userXId}, 'owner'),
        (${wsYId}, ${userYId}, 'owner')
      ON CONFLICT DO NOTHING`;

    // One run per workspace, each with one user + one assistant msg.
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${runXId}, ${wsXId}, ${userXId}, 'X run'),
        (${runYId}, ${wsYId}, ${userYId}, 'Y run')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
        (${runXId}, 'user', '[{"type":"text","text":"x prompt"}]'::jsonb, 1),
        (${runXId}, 'assistant', '[{"type":"text","text":"x reply"}]'::jsonb, 2),
        (${runYId}, 'user', '[{"type":"text","text":"y prompt"}]'::jsonb, 1),
        (${runYId}, 'assistant', '[{"type":"text","text":"y reply"}]'::jsonb, 2)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_runs WHERE id IN (${runXId}, ${runYId})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM users WHERE id IN (${userXId}, ${userYId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgXId}, ${orgYId})`;
    await migrator.end();
    await runtime.end();
  });

  it("runtime role cannot read any moe_runs row without session vars", async () => {
    const rows = (await runtime`SELECT count(*)::int AS n FROM moe_runs`) as unknown as Array<{
      n: number;
    }>;
    expect(rows[0].n).toBe(0);
  });

  it("user X (session vars set) sees their own run but not user Y's", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const ids = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      const rows = (await tx.execute(
        sql`SELECT id FROM moe_runs ORDER BY id`
      )) as unknown as Array<{ id: string }>;
      return rows.map((r) => r.id);
    });
    expect(ids).toContain(runXId);
    expect(ids).not.toContain(runYId);
  });

  it("user X cannot read moe_messages from user Y's run (messages policy follows runs)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const seen = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      return (await tx.execute(
        sql`SELECT run_id, sequence_num FROM moe_messages WHERE run_id = ${runYId}`
      )) as unknown as Array<{ run_id: string; sequence_num: number }>;
    });
    expect(seen).toHaveLength(0);
  });

  it("user X CAN read moe_messages from their own run", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const seen = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      return (await tx.execute(
        sql`SELECT sequence_num FROM moe_messages WHERE run_id = ${runXId} ORDER BY sequence_num`
      )) as unknown as Array<{ sequence_num: number }>;
    });
    expect(seen.map((r) => r.sequence_num)).toEqual([1, 2]);
  });

  it("attacker (random user + random org) sees zero moe_runs / moe_messages", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const attackerUser = "00000000-0000-0000-0000-0000000008bc";
    const attackerOrg = "00000000-0000-0000-0000-0000000008bd";
    const { runs, msgs } = await withRLS(
      db,
      { userId: attackerUser, orgId: attackerOrg },
      async (tx) => ({
        runs: (await tx.execute(sql`SELECT id FROM moe_runs`)) as unknown as Array<{ id: string }>,
        msgs: (await tx.execute(sql`SELECT id FROM moe_messages`)) as unknown as Array<{
          id: string;
        }>,
      })
    );
    expect(runs).toHaveLength(0);
    expect(msgs).toHaveLength(0);
  });

  it("INSERT INTO moe_runs with a cross-org workspace is rejected by WITH CHECK", async () => {
    const db = drizzle(runtime) as unknown as Database;
    // User X has active_org = X, but tries to write a run whose
    // workspace is in org Y. WITH CHECK demands org_id match.
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
        await tx.execute(sql`
          INSERT INTO moe_runs (workspace_id, user_id, title)
          VALUES (${wsYId}, ${userXId}, 'cross-org attempt')
        `);
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).not.toBeNull();
    expect(pgErrorCode(thrown)).toBe("42501");
  });

  // Sprint 33 — RLS WITH CHECK symmetry regression coverage.
  //
  // Before migration 0031, `moe_runs_isolation`'s WITH CHECK only
  // admitted writes when `moe_runs.workspace_id` belonged to a
  // workspace whose `org_id` matched `app_current_org_id()`. With
  // Clerk Prod's "Membership optional" toggle, personal-tier users
  // sign in WITHOUT an active org and `app_current_org_id()`
  // returns NULL — every INSERT fails with SQLSTATE 42501.
  //
  // 0031 mirrors USING in WITH CHECK (member-of-workspace OR
  // org-match). This test enforces the personal-tier path: user X
  // is a workspace member, has no active org, and writes a row.
  // Pre-0031 this was the failing chat-to-skill e2e shape.
  it("personal-tier (orgId=null) workspace member CAN INSERT moe_runs (Sprint 33 regression)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const inserted = await withRLS(db, { userId: userXId, orgId: null }, async (tx) => {
      const rows = (await tx.execute(sql`
        INSERT INTO moe_runs (workspace_id, user_id, title)
        VALUES (${wsXId}, ${userXId}, 'personal-tier write')
        RETURNING id
      `)) as unknown as Array<{ id: string }>;
      return rows;
    });
    expect(inserted).toHaveLength(1);
    // Tear down via migrator so afterAll's broad delete catches it
    // either way, but be explicit so a failure in afterAll doesn't
    // mask a leak from this test specifically.
    await migrator`DELETE FROM moe_runs WHERE id = ${inserted[0].id}`;
  });

  // Defense-in-depth: a non-member with no active org still cannot
  // write through the policy. This locks the symmetry fix to the
  // intended scope (member fallback only).
  it("personal-tier (orgId=null) NON-member cannot INSERT moe_runs", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const stranger = "00000000-0000-0000-0000-0000000008be";
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: stranger, orgId: null }, async (tx) => {
        await tx.execute(sql`
          INSERT INTO moe_runs (workspace_id, user_id, title)
          VALUES (${wsXId}, ${stranger}, 'stranger write attempt')
        `);
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).not.toBeNull();
    expect(pgErrorCode(thrown)).toBe("42501");
  });
});
