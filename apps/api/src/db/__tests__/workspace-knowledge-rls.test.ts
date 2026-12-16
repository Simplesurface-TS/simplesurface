// Load apps/api/.env so DATABASE_URL + MIGRATIONS_DATABASE_URL flow
// through. DB-backed integration test — skipped when env is absent
// (CI without a Postgres provision).
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { withRLS } from "../with-rls.js";
import type { Database } from "../index.js";

/**
 * Workspace-knowledge RLS: members only.
 *
 * Migration 0038 widened the RLS policies on
 *   workspace_entities, workspace_sources, workspace_facts,
 *   workspace_assumptions, skill_runs
 * to org-OR-membership; migration 0130 (K2, collaboration) takes them back to membership-only, the one model for
 * every workspace table. This file pins down the resulting contract:
 *
 *   1. Member-only access (no org-match) — readable
 *   2. Org-match-only access (no membership row) — NOT readable (closed by 0130)
 *   3. Stranger (neither) — NOT readable
 *
 * Each table gets the same three scenarios; the loop keeps the test
 * file declarative about what's being asserted (the policy shape is
 * identical across all five tables, so the test shape can be too).
 *
 * Test fixture topology (all seeded via migrator / BYPASSRLS):
 *
 *   orgX
 *   ├── workspaceX (owner: userX)
 *   │   └── workspace_members: userX (owner)
 *   │   └── one seed row per table (workspace_id = workspaceX)
 *   │
 *   userY: org-match path (active org = orgX) but NOT a workspace member
 *
 *   stranger: neither member nor org-matched (active org = orgY)
 *   orgY: empty
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("workspace-knowledge RLS — members only (0130)", () => {
  // Dedicated fixture ids so this suite can run concurrently with
  // other RLS suites without collision.
  const orgXId = "00000000-0000-0000-0000-00000000380a";
  const orgYId = "00000000-0000-0000-0000-00000000380b";
  const workspaceXId = "00000000-0000-0000-0000-00000000380c";
  const userXId = "00000000-0000-0000-0000-00000000380d"; // member of workspaceX
  const userYId = "00000000-0000-0000-0000-00000000380e"; // org-matched, NOT a member
  const strangerId = "00000000-0000-0000-0000-00000000380f"; // neither

  // Seed row ids — one per table.
  const entityId = "00000000-0000-0000-0000-0000000038e1";
  const sourceId = "00000000-0000-0000-0000-0000000038e2";
  const factId = "00000000-0000-0000-0000-0000000038e3";
  const assumptionId = "00000000-0000-0000-0000-0000000038e4";
  const skillRunId = "00000000-0000-0000-0000-0000000038e5";

  const testPredicateId = "test_pred_0038";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    // Base actors.
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgXId}, 'x_clerk_0038', 'Org X (0038)'),
        (${orgYId}, 'y_clerk_0038', 'Org Y (0038)')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userXId}, 'x0038@rls.test', 'User X 0038', 'clerk_x0038'),
        (${userYId}, 'y0038@rls.test', 'User Y 0038', 'clerk_y0038'),
        (${strangerId}, 'stranger0038@rls.test', 'Stranger 0038', 'clerk_stranger_0038')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${workspaceXId}, 'WS X (0038)', ${userXId}, ${orgXId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${workspaceXId}, ${userXId}, 'owner')
      ON CONFLICT DO NOTHING`;

    // Seed one row per workspace-knowledge table, all under workspaceXId.
    await migrator`
      INSERT INTO workspace_entities (id, workspace_id, type, canonical_name) VALUES
        (${entityId}, ${workspaceXId}, 'company', 'Test Co 0038')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_sources (id, workspace_id, type, reference) VALUES
        (${sourceId}, ${workspaceXId}, 'user_input', ${migrator.json({ note: "0038 test source" })})
      ON CONFLICT (id) DO NOTHING`;
    // workspace_facts requires a valid predicate FK — seed a minimal
    // test predicate. The seed-predicates.ts boot path may also
    // populate this in dev DBs; ON CONFLICT keeps both safe.
    await migrator`
      INSERT INTO predicates (id, description, applies_to, claim_schema) VALUES
        (${testPredicateId}, 'Test predicate for 0038 RLS suite', ARRAY['company']::text[], ${migrator.json({})})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_facts (
        id, workspace_id, entity_id, predicate_id, predicate_version,
        claim, confidence, valid_from, created_by
      ) VALUES (
        ${factId}, ${workspaceXId}, ${entityId}, ${testPredicateId}, 1,
        ${migrator.json({ v: 1 })}, 'med', NOW(), 'rls-test-0038'
      )
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_assumptions (id, workspace_id, name, value, created_by) VALUES
        (${assumptionId}, ${workspaceXId}, 'test_assumption_0038', ${migrator.json({ v: 1 })}, 'rls-test-0038')
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO skill_runs (
        id, workspace_id, user_id, skill_name, skill_version, status
      ) VALUES (
        ${skillRunId}, ${workspaceXId}, ${userXId}, 'test_skill_0038', '1.0.0', 'completed'
      )
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    // Clean up everything this suite wrote. ON DELETE CASCADE on the
    // workspaces FK takes care of most of the knowledge rows; we still
    // remove orphans explicitly for belt-and-braces.
    await migrator`DELETE FROM skill_runs WHERE id = ${skillRunId}`;
    await migrator`DELETE FROM workspace_assumptions WHERE id = ${assumptionId}`;
    await migrator`DELETE FROM workspace_facts WHERE id = ${factId}`;
    await migrator`DELETE FROM workspace_sources WHERE id = ${sourceId}`;
    await migrator`DELETE FROM workspace_entities WHERE id = ${entityId}`;
    await migrator`DELETE FROM predicates WHERE id = ${testPredicateId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${workspaceXId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${workspaceXId}`;
    await migrator`DELETE FROM users WHERE id IN (${userXId}, ${userYId}, ${strangerId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgXId}, ${orgYId})`;
    await migrator.end();
    await runtime.end();
  });

  // The five tables 0038 widened and 0130 narrowed, with their seed row id so the
  // policy assertions can target a known row. Same shape as
  // `it.each(...)` would generate but spelled out so the failure
  // output points at the specific table.
  const TABLES: ReadonlyArray<{ table: string; rowId: string }> = [
    { table: "workspace_entities", rowId: entityId },
    { table: "workspace_sources", rowId: sourceId },
    { table: "workspace_facts", rowId: factId },
    { table: "workspace_assumptions", rowId: assumptionId },
    { table: "skill_runs", rowId: skillRunId },
  ];

  describe.each(TABLES)("$table — three-scenario policy enforcement", ({ table, rowId }) => {
    it("member-only access: user X (member, no org context) sees the row", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: userXId, orgId: null }, async (tx) => {
        // sql.raw is required because `${table}` would be parameterised
        // as a value, not an identifier. The table list is a hard-
        // coded constant so SQL injection isn't a concern.
        const rows = await tx.execute(sql.raw(`SELECT id FROM ${table} WHERE id = '${rowId}'`));
        return rows as unknown as Array<{ id: string }>;
      });
      expect(visible).toHaveLength(1);
    });

    it("org-match-only access: user Y (NOT a member, active org = orgX) does NOT see the row (closed by 0130)", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: userYId, orgId: orgXId }, async (tx) => {
        const rows = await tx.execute(sql.raw(`SELECT id FROM ${table} WHERE id = '${rowId}'`));
        return rows as unknown as Array<{ id: string }>;
      });
      // A colleague in the same company who is not a member of the workspace gets nothing.
      expect(visible).toHaveLength(0);
    });

    it("stranger access: neither member nor org-matched — row is filtered out", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: strangerId, orgId: orgYId }, async (tx) => {
        const rows = await tx.execute(sql.raw(`SELECT id FROM ${table} WHERE id = '${rowId}'`));
        return rows as unknown as Array<{ id: string }>;
      });
      expect(visible).toHaveLength(0);
    });
  });
});
