/**
 * Erasure completeness guard.
 *
 * Account erasure (lib/erase-user.ts) only stays complete if EVERY
 * table that stores user-attributable data is handled. New tables get
 * added all the time (connectors, agents, spawn artifacts, … all landed
 * after the original users schema). This test introspects the LIVE
 * database for any table that references `users`/`workspaces` or carries
 * a user-id-shaped column, and fails if one is not documented in
 * `ERASURE_TABLE_COVERAGE`. A red bar here means: "you added a table
 * that touches users — decide how erasure handles it, then list it."
 *
 * DB-backed (needs the real schema). SKIP_DB_TESTS=1 opts out locally.
 */

import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { ERASURE_TABLE_COVERAGE } from "../erase-user.js";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof MIGRATOR_URL === "string" && MIGRATOR_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("eraseUser — schema coverage guard", () => {
  it("every user/workspace-touching table is documented in ERASURE_TABLE_COVERAGE", async () => {
    const sqlc = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    try {
      // (a) tables with a user-id-shaped or workspace_id column.
      const byColumn = await sqlc<{ table_name: string }[]>`
        SELECT DISTINCT table_name
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             column_name IN (
               'user_id', 'owner_id', 'owner_user_id', 'updated_by', 'created_by',
               'uploaded_by', 'extracted_by', 'actor_user_id', 'impersonator_user_id',
               'target_user_id', 'spent_by_user_id', 'workspace_id'
             )
             OR column_name LIKE '%_by_user_id'
           )`;

      // (b) tables with a foreign key onto users or workspaces (catches
      //     any oddly-named column the pattern above would miss).
      const byForeignKey = await sqlc<{ table_name: string }[]>`
        SELECT DISTINCT tc.table_name
          FROM information_schema.table_constraints tc
          JOIN information_schema.constraint_column_usage ccu
            ON tc.constraint_name = ccu.constraint_name
           AND tc.table_schema = ccu.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_schema = 'public'
           AND ccu.table_name IN ('users', 'workspaces')`;

      const touching = new Set<string>([
        ...byColumn.map((r) => r.table_name),
        ...byForeignKey.map((r) => r.table_name),
      ]);
      // The users row itself is handled (tombstone) but won't surface in
      // the introspection above; nothing else to special-case.
      touching.delete("users");

      const documented = new Set(Object.keys(ERASURE_TABLE_COVERAGE));
      const missing = [...touching].filter((t) => !documented.has(t)).sort();

      expect(
        missing,
        `These tables touch users/workspaces but are NOT covered by eraseUser. ` +
          `Add handling in lib/erase-user.ts AND an entry to ERASURE_TABLE_COVERAGE: ${missing.join(", ")}`
      ).toEqual([]);

      // Reverse direction: every documented table must actually EXIST.
      // This catches the opposite failure — eraseUser referencing a table
      // that a later migration dropped (e.g. the Studio teardown in 0059),
      // which would make the erasure transaction throw "relation does not
      // exist" in production.
      const existing = await sqlc<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
      const existingSet = new Set(existing.map((r) => r.table_name));
      const phantom = [...documented].filter((t) => !existingSet.has(t)).sort();

      expect(
        phantom,
        `ERASURE_TABLE_COVERAGE lists tables that do NOT exist in the schema ` +
          `(dropped by a migration?). Remove them from lib/erase-user.ts — a ` +
          `DELETE against a missing table aborts the whole erasure: ${phantom.join(", ")}`
      ).toEqual([]);
    } finally {
      await sqlc.end();
    }
  });
});
