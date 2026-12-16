// Load apps/api/.env so DATABASE_URL + MIGRATIONS_DATABASE_URL flow through. DB-backed: skipped without them; runs in
// CI's db-tests job as `blitz_api_app` (NOBYPASSRLS), so the policies really fire.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { withRLS } from "../with-rls.js";
import type { Database } from "../index.js";
import { pgErrorCode } from "../pg-error.js";

/**
 * Migration 0130 (K2, collaboration security floor): one RLS model, members only.
 *
 * Fixture (seeded by the migrator, BYPASSRLS), all in ONE company (org X):
 *
 *   workspace W (owner_id = alice)
 *     workspace_members: alice (owner), bob (editor), vera (viewer)
 *     one row in every workspace-scoped table
 *   workspace W2 (owner_id = carol): carol (owner)
 *   carol: same company, NOT a member of W
 *   dan:   same company, member of nothing (the person an owner adds)
 *
 * Asserted:
 *   - a same-company non-member (carol, active org X) reads 0 rows of W from every table and cannot write any;
 *   - a member (bob) still reads and writes as before;
 *   - nobody adds themselves to a workspace (self-insert fails at the database); only the owner adds people;
 *   - a member cannot promote their own row; their own position still moves;
 *   - creating a workspace still makes you its owner (the POST /workspaces and share-copy shape);
 *   - the org-pooled run count still sees the whole company, but only for the caller's own active org.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const RLS_VIOLATION = "42501";

describe.runIf(RUN)("members-only RLS (0130)", () => {
  const orgX = "00000000-0000-0000-0000-0000013000a1";
  const orgY = "00000000-0000-0000-0000-0000013000a2";
  const alice = "00000000-0000-0000-0000-0000013000b1";
  const bob = "00000000-0000-0000-0000-0000013000b2";
  const vera = "00000000-0000-0000-0000-0000013000b3";
  const carol = "00000000-0000-0000-0000-0000013000b4";
  const dan = "00000000-0000-0000-0000-0000013000b5";
  const ws = "00000000-0000-0000-0000-0000013000c1";
  const ws2 = "00000000-0000-0000-0000-0000013000c2";
  const run = "00000000-0000-0000-0000-0000013000d1";
  const entity = "00000000-0000-0000-0000-0000013000e1";
  const source = "00000000-0000-0000-0000-0000013000e2";
  const fact = "00000000-0000-0000-0000-0000013000e3";
  const assumption = "00000000-0000-0000-0000-0000013000e4";
  const skillRun = "00000000-0000-0000-0000-0000013000e5";
  const spawn = "00000000-0000-0000-0000-0000013000e6";
  const plan = "00000000-0000-0000-0000-0000013000e7";
  const predicate = "test_pred_0130";
  const created: string[] = [];

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    const m = migrator;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgX}, 'clerk_org_0130_x', 'Org X (0130)'),
        (${orgY}, 'clerk_org_0130_y', 'Org Y (0130)')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${alice}, 'alice0130@rls.test', 'Alice 0130', 'clerk_0130_alice'),
        (${bob}, 'bob0130@rls.test', 'Bob 0130', 'clerk_0130_bob'),
        (${vera}, 'vera0130@rls.test', 'Vera 0130', 'clerk_0130_vera'),
        (${carol}, 'carol0130@rls.test', 'Carol 0130', 'clerk_0130_carol'),
        (${dan}, 'dan0130@rls.test', 'Dan 0130', 'clerk_0130_dan')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${ws}, 'W (0130)', ${alice}, ${orgX}),
        (${ws2}, 'W2 (0130)', ${carol}, ${orgX})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${ws}, ${alice}, 'owner'),
        (${ws}, ${bob}, 'editor'),
        (${ws}, ${vera}, 'viewer'),
        (${ws2}, ${carol}, 'owner')
      ON CONFLICT DO NOTHING`;

    await m`
      INSERT INTO canvas_states (workspace_id, user_id, blocks, updated_by) VALUES
        (${ws}, ${alice}, '[]'::jsonb, ${alice}),
        (${ws}, ${bob}, '[]'::jsonb, ${bob})
      ON CONFLICT (workspace_id, user_id) DO NOTHING`;
    await m`
      INSERT INTO document_states (workspace_id, title) VALUES (${ws}, 'Legacy doc (0130)')
      ON CONFLICT (workspace_id) DO NOTHING`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, status) VALUES
        (${run}, ${ws}, ${alice}, 'Alice chat (0130)', 'running')`;
    await m`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
        (${run}, 'user', '[{"type":"text","text":"q"}]'::jsonb, 1)`;
    await m`
      INSERT INTO workspace_entities (id, workspace_id, type, canonical_name) VALUES
        (${entity}, ${ws}, 'company', 'Test Co 0130')`;
    await m`
      INSERT INTO workspace_sources (id, workspace_id, type, reference) VALUES
        (${source}, ${ws}, 'user_input', ${m.json({ note: "0130" })})`;
    await m`
      INSERT INTO predicates (id, description, applies_to, claim_schema) VALUES
        (${predicate}, 'Test predicate for 0130', ARRAY['company']::text[], ${m.json({})})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_facts (
        id, workspace_id, entity_id, predicate_id, predicate_version, claim, confidence, valid_from, created_by
      ) VALUES (
        ${fact}, ${ws}, ${entity}, ${predicate}, 1, ${m.json({ v: 1 })}, 'med', NOW(), 'rls-test-0130'
      )`;
    await m`
      INSERT INTO workspace_assumptions (id, workspace_id, name, value, created_by) VALUES
        (${assumption}, ${ws}, 'a_0130', ${m.json({ v: 1 })}, 'rls-test-0130')`;
    await m`
      INSERT INTO skill_runs (id, workspace_id, user_id, skill_name, skill_version, status) VALUES
        (${skillRun}, ${ws}, ${alice}, 'skill_0130', '1.0.0', 'completed')`;
    await m`
      INSERT INTO moe_run_spawn_artifacts (id, workspace_id, user_id, moe_run_id, block_id, block_type, content, geometry)
      VALUES (${spawn}, ${ws}, ${alice}, ${run}, 'blk-0130', 'text', '{}'::jsonb, '{}'::jsonb)`;
    await m`
      INSERT INTO moe_run_plans (id, run_id, workspace_id, user_id, status, proposal) VALUES
        (${plan}, ${run}, ${ws}, ${alice}, 'proposed', '{}'::jsonb)`;
  });

  afterAll(async () => {
    const m = migrator;
    const wss = [ws, ws2, ...created];
    // Explicit deletes child-first (belt-and-braces over the workspaces cascade); predicates and people last.
    await m`DELETE FROM moe_run_plans WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM moe_run_spawn_artifacts WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM skill_runs WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspace_assumptions WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspace_facts WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspace_sources WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspace_entities WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM document_states WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM canvas_states WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ANY(${wss})`;
    await m`DELETE FROM workspaces WHERE id = ANY(${wss})`;
    await m`DELETE FROM predicates WHERE id = ${predicate}`;
    await m`DELETE FROM users WHERE id IN (${alice}, ${bob}, ${vera}, ${carol}, ${dan})`;
    await m`DELETE FROM orgs WHERE id IN (${orgX}, ${orgY})`;
    await m.end();
    await runtime.end();
  });

  /** The tables 0130 rewrote, each with the column that ties a row to workspace W. */
  const TABLES: ReadonlyArray<{ table: string; key: string; value: () => string }> = [
    { table: "workspaces", key: "id", value: () => ws },
    { table: "workspace_members", key: "workspace_id", value: () => ws },
    { table: "canvas_states", key: "workspace_id", value: () => ws },
    { table: "document_states", key: "workspace_id", value: () => ws },
    { table: "moe_runs", key: "workspace_id", value: () => ws },
    { table: "moe_messages", key: "run_id", value: () => run },
    { table: "workspace_entities", key: "workspace_id", value: () => ws },
    { table: "workspace_sources", key: "workspace_id", value: () => ws },
    { table: "workspace_facts", key: "workspace_id", value: () => ws },
    { table: "workspace_assumptions", key: "workspace_id", value: () => ws },
    { table: "skill_runs", key: "workspace_id", value: () => ws },
    { table: "moe_run_spawn_artifacts", key: "workspace_id", value: () => ws },
    { table: "moe_run_plans", key: "workspace_id", value: () => ws },
  ];

  // The table names and key columns are constants above, so sql.raw carries no injection risk.
  const count = (userId: string, orgId: string | null, table: string, key: string, value: string) =>
    withRLS(db, { userId, orgId }, async (tx) => {
      const rows = (await tx.execute(
        sql.raw(`SELECT count(*)::int AS n FROM ${table} WHERE ${key} = '${value}'`)
      )) as unknown as Array<{ n: number }>;
      return rows[0]!.n;
    });
  /** A no-op write (key = key), returning how many rows the policy let it touch. */
  const touch = (userId: string, orgId: string | null, table: string, key: string, value: string) =>
    withRLS(db, { userId, orgId }, async (tx) => {
      const rows = (await tx.execute(
        sql.raw(`UPDATE ${table} SET ${key} = ${key} WHERE ${key} = '${value}' RETURNING 1`)
      )) as unknown as unknown[];
      return rows.length;
    });
  const remove = (
    userId: string,
    orgId: string | null,
    table: string,
    key: string,
    value: string
  ) =>
    withRLS(db, { userId, orgId }, async (tx) => {
      const rows = (await tx.execute(
        sql.raw(`DELETE FROM ${table} WHERE ${key} = '${value}' RETURNING 1`)
      )) as unknown as unknown[];
      return rows.length;
    });
  const refused = async (fn: () => Promise<unknown>) => {
    let thrown: unknown = null;
    try {
      await fn();
    } catch (err) {
      thrown = err;
    }
    expect(thrown, "expected the database to refuse the write").not.toBeNull();
    expect(pgErrorCode(thrown)).toBe(RLS_VIOLATION);
  };

  it("runs as a role that cannot bypass RLS (otherwise every assertion here is a no-op)", async () => {
    const [row] = (await runtime`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`) as unknown as Array<{
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>;
    expect(row).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  describe.each(TABLES)("$table", ({ table, key, value }) => {
    it("a same-company non-member reads 0 rows and can neither update nor delete one", async () => {
      expect(await count(carol, orgX, table, key, value())).toBe(0);
      expect(await touch(carol, orgX, table, key, value())).toBe(0);
      expect(await remove(carol, orgX, table, key, value())).toBe(0);
      // Still there (the migrator sees everything).
      const [left] = (await migrator.unsafe(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${key} = '${value()}'`
      )) as unknown as Array<{ n: number }>;
      expect(left!.n).toBeGreaterThan(0);
    });

    it("a member reads and writes as before", async () => {
      expect(await count(bob, orgX, table, key, value())).toBeGreaterThan(0);
      expect(await touch(bob, orgX, table, key, value())).toBeGreaterThan(0);
    });
  });

  it("a same-company non-member cannot insert into the workspace", async () => {
    await refused(() =>
      withRLS(db, { userId: carol, orgId: orgX }, (tx) =>
        tx.execute(
          sql`INSERT INTO moe_runs (workspace_id, user_id, title) VALUES (${ws}, ${carol}, 'x')`
        )
      )
    );
    await refused(() =>
      withRLS(db, { userId: carol, orgId: orgX }, (tx) =>
        tx.execute(sql`
          INSERT INTO workspace_entities (workspace_id, type, canonical_name) VALUES (${ws}, 'company', 'x')`)
      )
    );
  });

  it("a member still inserts into the workspace", async () => {
    const rows = (await withRLS(db, { userId: bob, orgId: orgX }, (tx) =>
      tx.execute(sql`
        INSERT INTO moe_runs (workspace_id, user_id, title) VALUES (${ws}, ${bob}, 'Bob chat (0130)')
        RETURNING id`)
    )) as unknown as Array<{ id: string }>;
    expect(rows).toHaveLength(1);
  });

  it("members see each other's member rows; a non-member sees none", async () => {
    const seen = (userId: string) =>
      withRLS(db, { userId, orgId: orgX }, async (tx) => {
        const rows = (await tx.execute(
          sql`SELECT user_id FROM workspace_members WHERE workspace_id = ${ws} ORDER BY user_id`
        )) as unknown as Array<{ user_id: string }>;
        return rows.map((r) => r.user_id);
      });
    expect(await seen(bob)).toEqual([alice, bob, vera].sort());
    expect(await seen(carol)).toEqual([]);
  });

  describe("adding people", () => {
    const addMember = (caller: string, userId: string, role: string, workspaceId = ws) =>
      withRLS(db, { userId: caller, orgId: orgX }, (tx) =>
        tx.execute(sql`
          INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${workspaceId}, ${userId}, ${role})`)
      );

    it("nobody adds themselves to someone else's workspace, as any role", async () => {
      await refused(() => addMember(carol, carol, "viewer"));
      await refused(() => addMember(carol, carol, "owner"));
      await refused(() => addMember(bob, bob, "editor", ws2));
      await refused(() => addMember(dan, dan, "owner"));
    });

    it("an editor cannot add someone; the owner can", async () => {
      await refused(() => addMember(bob, dan, "viewer"));
      await addMember(alice, dan, "viewer");
      const [row] = (await migrator`
        SELECT role FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${dan}`) as unknown as Array<{
        role: string;
      }>;
      expect(row?.role).toBe("viewer");
      // The owner removes them again.
      expect(await remove(alice, orgX, "workspace_members", "user_id", dan)).toBe(1);
    });
  });

  describe("changing member rows", () => {
    it("a viewer cannot promote their own row", async () => {
      await refused(() =>
        withRLS(db, { userId: vera, orgId: orgX }, (tx) =>
          tx.execute(sql`
            UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ${ws} AND user_id = ${vera}`)
        )
      );
      const [row] = (await migrator`
        SELECT role FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${vera}`) as unknown as Array<{
        role: string;
      }>;
      expect(row?.role).toBe("viewer");
    });

    it("a member still moves their own row (sidebar order)", async () => {
      const rows = (await withRLS(db, { userId: vera, orgId: orgX }, (tx) =>
        tx.execute(sql`
          UPDATE workspace_members SET position = 7 WHERE workspace_id = ${ws} AND user_id = ${vera}
          RETURNING position`)
      )) as unknown as Array<{ position: number }>;
      expect(rows).toEqual([{ position: 7 }]);
    });

    it("an editor cannot touch someone else's row; the owner can", async () => {
      const editorTouch = (await withRLS(db, { userId: bob, orgId: orgX }, (tx) =>
        tx.execute(sql`
          UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ${ws} AND user_id = ${alice}
          RETURNING 1`)
      )) as unknown as unknown[];
      expect(editorTouch).toHaveLength(0);

      const ownerTouch = (await withRLS(db, { userId: alice, orgId: orgX }, (tx) =>
        tx.execute(sql`
          UPDATE workspace_members SET role = 'editor' WHERE workspace_id = ${ws} AND user_id = ${vera}
          RETURNING role`)
      )) as unknown as Array<{ role: string }>;
      expect(ownerTouch).toEqual([{ role: "editor" }]);
      await migrator`UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ${ws} AND user_id = ${vera}`;
    });

    it("a member can leave (delete their own row); an editor cannot remove someone else", async () => {
      expect(await remove(bob, orgX, "workspace_members", "user_id", alice)).toBe(0);
      await migrator`
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${dan}, 'viewer')
        ON CONFLICT DO NOTHING`;
      expect(
        (await withRLS(db, { userId: dan, orgId: orgX }, (tx) =>
          tx.execute(sql`
            DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${dan} RETURNING 1`)
        )) as unknown as unknown[]
      ).toHaveLength(1);
    });
  });

  describe("creating a workspace", () => {
    it("the POST /workspaces and share-copy shape: the creator inserts it, reads it back and becomes its owner", async () => {
      const id = "00000000-0000-0000-0000-0000013000f1";
      created.push(id);
      await withRLS(db, { userId: carol, orgId: orgX }, async (tx) => {
        const inserted = (await tx.execute(sql`
          INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${id}, 'Carol new (0130)', ${carol}, ${orgX})
          RETURNING id`)) as unknown as Array<{ id: string }>;
        expect(inserted).toHaveLength(1);
        await tx.execute(sql`
          INSERT INTO workspace_members (workspace_id, user_id, role, position) VALUES (${id}, ${carol}, 'owner', 0)`);
      });
      const roles = (await withRLS(db, { userId: carol, orgId: orgX }, (tx) =>
        tx.execute(sql`SELECT role FROM workspace_members WHERE workspace_id = ${id}`)
      )) as unknown as Array<{ role: string }>;
      expect(roles).toEqual([{ role: "owner" }]);
    });

    it("a creator cannot make the new workspace someone else's, nor create one under another company", async () => {
      const spoofId = "00000000-0000-0000-0000-0000013000f2";
      created.push(spoofId);
      await refused(() =>
        withRLS(db, { userId: carol, orgId: orgX }, (tx) =>
          tx.execute(sql`
            INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${spoofId}, 'spoof', ${alice}, ${orgX})`)
        )
      );
      // Their own new workspace, but under a company they are not acting for: refused as before 0130.
      const crossOrg = "00000000-0000-0000-0000-0000013000f3";
      created.push(crossOrg);
      await refused(() =>
        withRLS(db, { userId: carol, orgId: orgX }, (tx) =>
          tx.execute(sql`
            INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${crossOrg}, 'cross', ${carol}, ${orgY})`)
        )
      );
    });
  });

  describe("the org-pooled concurrent-run count", () => {
    const orgCount = (userId: string, orgId: string | null, asked: string) =>
      withRLS(db, { userId, orgId }, async (tx) => {
        const rows = (await tx.execute(
          sql`SELECT app_org_running_moe_runs(${asked}::uuid) AS n`
        )) as unknown as Array<{ n: number }>;
        return Number(rows[0]!.n);
      });

    it("counts the company's running runs, also in workspaces the caller is not in", async () => {
      expect(await orgCount(carol, orgX, orgX)).toBeGreaterThanOrEqual(1);
    });

    it("answers 0 for an org the caller is not acting under", async () => {
      expect(await orgCount(carol, orgY, orgX)).toBe(0);
      expect(await orgCount(carol, null, orgX)).toBe(0);
    });
  });
});
