/**
 * Migration 0132 (K4): the canvas re-key, run for real on a seeded database. DB-backed: skipped without DATABASE_URL;
 * CI's db-tests job runs it (every migration applied first, fixtures written by the migrator, as CI seeds).
 *
 * Inside ONE transaction that is always rolled back, in a scratch schema placed first on the search path: the tables
 * the migration reads and writes (users, workspaces, workspace_members, canvas_states) as they stood before 0132 —
 * one canvas row per workspace — seeded with workspaces and their canvases. Then the real 0132 file runs, twice.
 * Nothing in the shared tables is locked or changed, so the other DB suites running beside this one are untouched.
 *
 * Asserted: every row keeps its blocks, connections, version and tombstones; the row goes to the workspace's owner
 * member, and with no owner member to workspaces.owner_id; the key is (workspace_id, user_id), so a second person's
 * canvas in the same workspace now fits; the shared-blocks table, its rules and its guard exist; re-running changes
 * nothing.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import postgres from "postgres";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof MIGRATOR_URL === "string" && MIGRATOR_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL("../../../drizzle/0132_personal_canvases.sql", import.meta.url)),
  "utf8"
);

class Rollback extends Error {}

describe.runIf(RUN)("migration 0132 — one canvas per person", () => {
  it("gives each workspace's canvas to its owner, keeps every block, re-keys, and is safe to re-run", async () => {
    const sql = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    const schema = `k4_mig_${randomUUID().slice(0, 8)}`;
    const owner = randomUUID();
    const editor = randomUUID();
    const founder = randomUUID();
    const ws1 = randomUUID();
    const ws2 = randomUUID();
    const blocks1 = [
      {
        id: "blk-1",
        type: "text",
        x: 10,
        y: 20,
        width: 300,
        height: 120,
        data: { type: "text", content: "<p>Keep me</p>" },
        tags: [],
        locked: false,
        createdAt: "2026-10-01T00:00:00Z",
        updatedAt: "2026-10-01T00:00:00Z",
      },
    ];
    const connections1 = [{ id: "c-1", fromBlockId: "blk-1", toBlockId: "blk-2" }];
    let checked = false;
    try {
      await sql
        .begin(async (tx) => {
          // The pre-0132 shape, in a scratch schema that shadows public for this transaction only.
          await tx.unsafe(`
            CREATE SCHEMA ${schema};
            SET LOCAL search_path TO ${schema}, public;
            CREATE TABLE ${schema}.users (LIKE public.users INCLUDING DEFAULTS);
            ALTER TABLE ${schema}.users ADD PRIMARY KEY (id);
            CREATE TABLE ${schema}.workspaces (LIKE public.workspaces INCLUDING DEFAULTS);
            ALTER TABLE ${schema}.workspaces ADD PRIMARY KEY (id);
            CREATE TABLE ${schema}.workspace_members (LIKE public.workspace_members INCLUDING DEFAULTS);
            CREATE TABLE ${schema}.canvas_states (LIKE public.canvas_states INCLUDING DEFAULTS);
            ALTER TABLE ${schema}.canvas_states DROP COLUMN user_id;
            ALTER TABLE ${schema}.canvas_states DROP COLUMN shared_placements;
            ALTER TABLE ${schema}.canvas_states
              ADD CONSTRAINT canvas_states_pkey PRIMARY KEY (workspace_id);
          `);
          // The scratch tables shadow public's for the rest of this transaction.
          const [where] = await tx<{ nspname: string }[]>`
            SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.oid = 'canvas_states'::regclass`;
          expect(where!.nspname).toBe(schema);

          await tx`
            INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${owner}, 'owner0132@rls.test', 'Owner 0132', 'clerk_0132_owner'),
              (${editor}, 'editor0132@rls.test', 'Editor 0132', 'clerk_0132_editor'),
              (${founder}, 'founder0132@rls.test', 'Founder 0132', 'clerk_0132_founder')`;
          // ws1: an owner member, and owner_id naming the editor (the member row wins). ws2: no owner member row.
          await tx`
            INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${ws1}, 'W1 (0132)', ${editor}, ${randomUUID()}),
              (${ws2}, 'W2 (0132)', ${founder}, ${randomUUID()})`;
          await tx`
            INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${ws1}, ${owner}, 'owner'),
              (${ws1}, ${editor}, 'editor'),
              (${ws2}, ${editor}, 'editor')`;
          await tx`
            INSERT INTO canvas_states (workspace_id, blocks, connections, version, deleted_block_ids, updated_by)
            VALUES
              (${ws1}, ${tx.json(blocks1)}, ${tx.json(connections1)}, 7,
               ${tx.json({ "blk-9": "2026-10-01T00:00:00Z" })}, ${editor}),
              (${ws2}, '[]'::jsonb, '[]'::jsonb, 3, '{}'::jsonb, ${founder})`;

          const read = () => tx<
            {
              workspace_id: string;
              user_id: string;
              blocks: unknown;
              connections: unknown;
              version: number;
              deleted_block_ids: unknown;
              shared_placements: unknown;
            }[]
          >`
            SELECT workspace_id, user_id, blocks, connections, version, deleted_block_ids, shared_placements
            FROM canvas_states ORDER BY version DESC`;

          await tx.unsafe(MIGRATION_SQL);
          const once = await read();
          await tx.unsafe(MIGRATION_SQL); // re-run: changes nothing
          expect(await read()).toEqual(once);

          expect(once).toHaveLength(2);
          const [r1, r2] = once;
          // The owner member gets the row, not workspaces.owner_id (which names the editor here).
          expect(r1!.workspace_id).toBe(ws1);
          expect(r1!.user_id).toBe(owner);
          expect(r1!.blocks).toEqual(blocks1);
          expect(r1!.connections).toEqual(connections1);
          expect(r1!.version).toBe(7);
          expect(r1!.deleted_block_ids).toEqual({ "blk-9": "2026-10-01T00:00:00Z" });
          expect(r1!.shared_placements).toEqual([]);
          // No owner member: workspaces.owner_id.
          expect(r2!.workspace_id).toBe(ws2);
          expect(r2!.user_id).toBe(founder);
          expect(r2!.version).toBe(3);

          const key = await tx<{ attname: string }[]>`
            SELECT a.attname FROM pg_constraint c
            JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
            WHERE c.conrelid = 'canvas_states'::regclass AND c.contype = 'p'
            ORDER BY k.ord`;
          expect(key.map((k) => k.attname)).toEqual(["workspace_id", "user_id"]);
          const [fk] = await tx<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_constraint
            WHERE conrelid = 'canvas_states'::regclass AND contype = 'f'
              AND conname = 'canvas_states_user_id_users_id_fk'`;
          expect(fk!.n).toBe(1);
          const policies = await tx<{ policyname: string }[]>`
            SELECT policyname FROM pg_policies WHERE schemaname = ${schema} ORDER BY policyname`;
          expect(policies.map((p) => p.policyname)).toEqual([
            "canvas_shared_blocks_change",
            "canvas_shared_blocks_read",
            "canvas_shared_blocks_remove_note",
            "canvas_shared_blocks_share",
            "canvas_states_isolation",
          ]);
          const [guard] = await tx<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_trigger
            WHERE tgrelid = 'canvas_shared_blocks'::regclass AND tgname = 'canvas_shared_blocks_guard'`;
          expect(guard!.n).toBe(1);

          // A second person's canvas in the same workspace now fits; the same person twice does not.
          await tx`INSERT INTO canvas_states (workspace_id, user_id) VALUES (${ws1}, ${editor})`;
          let dup: unknown = null;
          await tx
            .savepoint(async (sp) => {
              await sp`INSERT INTO canvas_states (workspace_id, user_id) VALUES (${ws1}, ${editor})`;
            })
            .catch((err) => {
              dup = err;
            });
          expect((dup as { code?: string } | null)?.code).toBe("23505");

          checked = true;
          throw new Rollback();
        })
        .catch((err) => {
          if (!(err instanceof Rollback)) throw err;
        });
    } finally {
      await sql.end();
    }
    expect(checked).toBe(true);
  });
});
