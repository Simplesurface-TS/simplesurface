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
 * Sprint 19 (Admin role) PR 1 — admin_audit_log RLS policy tests.
 *
 * Migration 0039 ships the table with these guarantees:
 *
 *   1. SELECT allowed only when the runtime user is a platform
 *      admin (users.is_admin = true OR users.role = 'admin').
 *      Non-admin SELECTs return zero rows even when the row exists.
 *
 *   2. No INSERT / UPDATE / DELETE policy is created. Under the
 *      runtime role (blitz_api_app, no BYPASSRLS), write attempts
 *      are blocked entirely. The audit helper writes via adminDb
 *      (BYPASSRLS) which is the only intentional writer.
 *
 * This file pins those guarantees down with three actors and a
 * seeded audit row, mirroring the shape of
 * workspace-knowledge-rls.test.ts (which is the canonical example
 * in this codebase for RLS contract tests).
 *
 * Test fixture topology (all seeded via migrator / BYPASSRLS):
 *
 *   admin user  → users.is_admin = true                  (CAN read)
 *   member user → users.is_admin = false, role = 'member' (cannot read)
 *   stranger    → never seeded into users at all           (cannot read)
 *   one audit row authored by admin user.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("admin_audit_log RLS — migration 0039", () => {
  // Dedicated fixture ids — UUID 4-th nibble = 39 so they sort
  // distinctly in DB inspections and never collide with other RLS
  // suites' fixtures.
  const adminUserId = "00000000-0000-0000-0000-00000000390a";
  const memberUserId = "00000000-0000-0000-0000-00000000390b";
  const strangerUserId = "00000000-0000-0000-0000-00000000390c";
  const auditRowId = "00000000-0000-0000-0000-0000000039e1";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    // Two seeded users + one ghost id. The ghost (strangerUserId)
    // never gets a users row — it represents "the runtime session
    // var points at an id we don't know about", which the policy
    // should treat as non-admin.
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin) VALUES
        (${adminUserId}, 'admin0039@rls.test', 'Admin 0039', 'clerk_admin_0039', 'admin', true),
        (${memberUserId}, 'member0039@rls.test', 'Member 0039', 'clerk_member_0039', 'member', false)
      ON CONFLICT (clerk_user_id) DO NOTHING`;

    // Seed one audit row authored by the admin user. The row is the
    // SELECT target for the policy assertions below.
    await migrator`
      INSERT INTO admin_audit_log (id, actor_user_id, actor_role, action, target_type, target_id, metadata)
      VALUES (${auditRowId}, ${adminUserId}, 'platform', 'admin.test.0039', NULL, NULL, ${migrator.json({ pr: 1 })})
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM admin_audit_log WHERE id = ${auditRowId}`;
    // Cascade isn't on this FK; clean up explicitly.
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id IN (${adminUserId}, ${memberUserId}, ${strangerUserId})`;
    await migrator`DELETE FROM users WHERE id IN (${adminUserId}, ${memberUserId})`;
    await migrator.end();
    await runtime.end();
  });

  describe("SELECT policy", () => {
    it("admin user CAN SELECT rows (is_admin=true matches the policy)", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: adminUserId, orgId: null }, async (tx) => {
        const rows = await tx.execute(sql`SELECT id FROM admin_audit_log WHERE id = ${auditRowId}`);
        return rows as unknown as Array<{ id: string }>;
      });
      expect(visible).toHaveLength(1);
    });

    it("non-admin user CANNOT SELECT rows (policy filters them out)", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: memberUserId, orgId: null }, async (tx) => {
        const rows = await tx.execute(sql`SELECT id FROM admin_audit_log WHERE id = ${auditRowId}`);
        return rows as unknown as Array<{ id: string }>;
      });
      expect(visible).toHaveLength(0);
    });

    it("session-var pointing at an unknown user id CANNOT SELECT rows", async () => {
      const db = drizzle(runtime) as unknown as Database;
      const visible = await withRLS(db, { userId: strangerUserId, orgId: null }, async (tx) => {
        const rows = await tx.execute(sql`SELECT id FROM admin_audit_log WHERE id = ${auditRowId}`);
        return rows as unknown as Array<{ id: string }>;
      });
      expect(visible).toHaveLength(0);
    });
  });

  describe("write boundary (no INSERT/UPDATE/DELETE policy)", () => {
    // Postgres RLS semantics for "no policy exists for a command":
    //   - INSERT: rejected with a "new row violates row-level
    //     security policy" error — the only command that errors,
    //     because INSERT has nothing to filter (it's an addition).
    //   - UPDATE / DELETE: the USING clause has no match, so the
    //     command affects 0 rows and succeeds (no error).
    //
    // The "no writes possible" guarantee therefore lives in TWO
    // assertions per write: (a) for INSERT, the throw; (b) for
    // UPDATE/DELETE, the row's pre-attempt state remains intact
    // when read back via the migrator. Together they prove the
    // runtime role cannot mutate the audit log.
    it("admin user CANNOT INSERT (no INSERT policy → command aborted)", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await expect(
        withRLS(db, { userId: adminUserId, orgId: null }, async (tx) => {
          await tx.execute(
            sql`INSERT INTO admin_audit_log (actor_user_id, actor_role, action) VALUES (${adminUserId}, 'platform', 'admin.test.insert_attempt')`
          );
        })
      ).rejects.toBeDefined();

      // Belt-and-braces: confirm via migrator that no row with the
      // attempted action key got through.
      const rows =
        await migrator`SELECT id FROM admin_audit_log WHERE action = 'admin.test.insert_attempt'`;
      expect(rows.length).toBe(0);
    });

    it("admin user UPDATE affects 0 rows and leaves the audit row intact", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await withRLS(db, { userId: adminUserId, orgId: null }, async (tx) => {
        await tx.execute(
          sql`UPDATE admin_audit_log SET action = 'admin.test.tampered' WHERE id = ${auditRowId}`
        );
      });
      // Read via migrator (BYPASSRLS) — the row's action should be
      // the original seed value, NOT the tampered one.
      const rows = await migrator`SELECT action FROM admin_audit_log WHERE id = ${auditRowId}`;
      expect(rows.length).toBe(1);
      expect(rows[0].action).toBe("admin.test.0039");
    });

    it("admin user DELETE affects 0 rows and the audit row survives", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await withRLS(db, { userId: adminUserId, orgId: null }, async (tx) => {
        await tx.execute(sql`DELETE FROM admin_audit_log WHERE id = ${auditRowId}`);
      });
      const rows = await migrator`SELECT id FROM admin_audit_log WHERE id = ${auditRowId}`;
      expect(rows.length).toBe(1);
    });
  });
});
