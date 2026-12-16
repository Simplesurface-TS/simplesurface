// Load apps/api/.env so DATABASE_URL + MIGRATIONS_DATABASE_URL flow
// through. DB-backed integration test — skipped when env is absent
// (CI without a Postgres provision).
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { withRLS } from "../with-rls.js";
import type { Database } from "../index.js";
import { resolveActiveOrgId } from "../../plugins/clerk-auth.js";
import { handleClerkEvent } from "../../routes/webhooks/clerk.js";

/**
 * Repo review 2026-07-02, finding S1 — `orgs` RLS policy tests
 * (migration 0084).
 *
 * The migration ships ENABLE + FORCE row-level security on `orgs`
 * with a SELECT-only policy:
 *
 *   1. A session can read the org its verified JWT marked active
 *      (`app_current_org_id()`), covering freshly created orgs that
 *      own no workspaces yet.
 *   2. A session can read any org that owns a workspace the user is
 *      a member of (team orgs AND personal orgs — a personal org's
 *      owner is a member of its workspace).
 *   3. Everything else is invisible, and the runtime role cannot
 *      INSERT / UPDATE / DELETE `orgs` at all (no write policy).
 *
 * The two legitimate pre-session paths moved to adminDb in the same
 * PR are proven still-working here, against the FORCED table:
 *
 *   4. Login/first-request lazy org-resolution
 *      (`resolveActiveOrgId`, now called with `fastify.adminDb`).
 *   5. Clerk `organization.*` webhook sync (`handleClerkEvent`,
 *      handlers now write via `fastify.adminDb`).
 *
 * Mirrors admin-audit-log-rls.test.ts, the canonical RLS contract
 * suite. All fixtures seeded via migrator (BYPASSRLS); assertions
 * run on the runtime role (blitz_api_app, NOBYPASSRLS) so policies
 * actually fire in CI's db-tests job.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("orgs RLS — migration 0084", () => {
  // Dedicated fixture ids — UUID 4th group = 0084 so they sort
  // distinctly and never collide with other suites' fixtures.
  const teamOrgId = "00000000-0000-0000-0084-00000000000a";
  const otherOrgId = "00000000-0000-0000-0084-00000000000b";
  const personalOrgId = "00000000-0000-0000-0084-00000000000c";
  const freshOrgId = "00000000-0000-0000-0084-00000000000d";
  const memberUserId = "00000000-0000-0000-0084-00000000001a";
  const ownerUserId = "00000000-0000-0000-0084-00000000001b";
  const strangerUserId = "00000000-0000-0000-0084-00000000001c";
  const teamWsId = "00000000-0000-0000-0084-00000000002a";
  const personalWsId = "00000000-0000-0000-0084-00000000002b";
  const lazyClerkOrgId = "clerk_org_0084_lazy";
  const webhookClerkOrgId = "clerk_org_0084_webhook";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
        (${teamOrgId}, 'clerk_org_0084_team', 'Team Org 0084', false),
        (${otherOrgId}, 'clerk_org_0084_other', 'Other Org 0084', false),
        (${personalOrgId}, 'clerk_org_0084_personal', 'Personal Org 0084', true),
        (${freshOrgId}, 'clerk_org_0084_fresh', 'Fresh Org 0084', false)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${memberUserId}, 'member0084@rls.test', 'Member 0084', 'clerk_member_0084'),
        (${ownerUserId}, 'owner0084@rls.test', 'Owner 0084', 'clerk_owner_0084'),
        (${strangerUserId}, 'stranger0084@rls.test', 'Stranger 0084', 'clerk_stranger_0084')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${teamWsId}, 'WS 0084 Team', ${memberUserId}, ${teamOrgId}),
        (${personalWsId}, 'WS 0084 Personal', ${ownerUserId}, ${personalOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${teamWsId}, ${memberUserId}, 'editor'),
        (${personalWsId}, ${ownerUserId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${teamWsId}, ${personalWsId})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${teamWsId}, ${personalWsId})`;
    await migrator`
      DELETE FROM orgs WHERE clerk_org_id IN (
        'clerk_org_0084_team', 'clerk_org_0084_other', 'clerk_org_0084_personal',
        'clerk_org_0084_fresh', ${lazyClerkOrgId}, ${webhookClerkOrgId})`;
    await migrator`DELETE FROM users WHERE id IN (${memberUserId}, ${ownerUserId}, ${strangerUserId})`;
    await migrator.end();
    await runtime.end();
  });

  /** SELECT the fixture org ids visible to the given RLS context. */
  async function visibleOrgs(ctx: { userId: string; orgId: string | null }): Promise<string[]> {
    const db = drizzle(runtime) as unknown as Database;
    return withRLS(db, ctx, async (tx) => {
      const rows = (await tx.execute(
        sql`SELECT id FROM orgs WHERE id IN (${teamOrgId}, ${otherOrgId}, ${personalOrgId}, ${freshOrgId}) ORDER BY id`
      )) as unknown as Array<{ id: string }>;
      return rows.map((r) => r.id);
    });
  }

  describe("SELECT policy", () => {
    it("a workspace member CAN read the org that owns their workspace", async () => {
      const ids = await visibleOrgs({ userId: memberUserId, orgId: null });
      expect(ids).toContain(teamOrgId);
    });

    it("a non-member CANNOT read a foreign org", async () => {
      const ids = await visibleOrgs({ userId: memberUserId, orgId: null });
      expect(ids).not.toContain(otherOrgId);
      expect(ids).not.toContain(personalOrgId);
    });

    it("a personal-org owner CAN read their personal org", async () => {
      const ids = await visibleOrgs({ userId: ownerUserId, orgId: null });
      expect(ids).toEqual([personalOrgId]);
    });

    it("the JWT-active-org branch admits a fresh org with no workspaces yet", async () => {
      // First request after creating an org: the verified JWT carries
      // the new org id, but no workspace/membership rows exist yet.
      const ids = await visibleOrgs({ userId: memberUserId, orgId: freshOrgId });
      expect(ids).toContain(freshOrgId);
    });

    it("a user with no memberships and no active org sees NO org rows", async () => {
      const ids = await visibleOrgs({ userId: strangerUserId, orgId: null });
      expect(ids).toEqual([]);
    });
  });

  describe("write boundary (no INSERT/UPDATE/DELETE policy for the runtime role)", () => {
    // Postgres RLS semantics for "no policy for a command": INSERT
    // errors ("new row violates row-level security policy"); UPDATE /
    // DELETE match 0 rows and succeed silently. Both shapes are
    // asserted, with a migrator read-back as the source of truth.
    it("INSERT is rejected even for a member of other orgs", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await expect(
        withRLS(db, { userId: memberUserId, orgId: teamOrgId }, async (tx) => {
          await tx.execute(
            sql`INSERT INTO orgs (clerk_org_id, name) VALUES ('clerk_org_0084_forged', 'Forged')`
          );
        })
      ).rejects.toBeDefined();
      const rows = await migrator`SELECT id FROM orgs WHERE clerk_org_id = 'clerk_org_0084_forged'`;
      expect(rows.length).toBe(0);
    });

    it("UPDATE affects 0 rows — even the caller's own org row stays intact", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await withRLS(db, { userId: memberUserId, orgId: teamOrgId }, async (tx) => {
        await tx.execute(sql`UPDATE orgs SET name = 'tampered' WHERE id = ${teamOrgId}`);
      });
      const rows = await migrator`SELECT name FROM orgs WHERE id = ${teamOrgId}`;
      expect(rows[0].name).toBe("Team Org 0084");
    });

    it("DELETE affects 0 rows and the org survives", async () => {
      const db = drizzle(runtime) as unknown as Database;
      await withRLS(db, { userId: memberUserId, orgId: teamOrgId }, async (tx) => {
        await tx.execute(sql`DELETE FROM orgs WHERE id = ${teamOrgId}`);
      });
      const rows = await migrator`SELECT id FROM orgs WHERE id = ${teamOrgId}`;
      expect(rows.length).toBe(1);
    });
  });

  describe("login lazy org-resolution (moved to adminDb in this PR)", () => {
    it("resolveActiveOrgId on the BYPASSRLS handle upserts + resolves, idempotently", async () => {
      const adminDb = drizzle(migrator) as unknown as Database;
      const first = await resolveActiveOrgId(adminDb, lazyClerkOrgId);
      expect(first).toBeTruthy();
      const second = await resolveActiveOrgId(adminDb, lazyClerkOrgId);
      expect(second).toBe(first);
      const rows = await migrator`SELECT id FROM orgs WHERE clerk_org_id = ${lazyClerkOrgId}`;
      expect(rows.length).toBe(1);
      expect(rows[0].id).toBe(first);
    });

    it("the runtime role CANNOT perform the lazy upsert (why the move was load-bearing)", async () => {
      // Pre-0084 this ran on `fastify.db`. Under FORCE RLS the
      // pre-session SELECT sees nothing and the placeholder INSERT is
      // rejected — pinned here so nobody wires it back to the runtime
      // handle and finds out in production login.
      const runtimeDb = drizzle(runtime) as unknown as Database;
      await expect(resolveActiveOrgId(runtimeDb, "clerk_org_0084_lazy_runtime")).rejects.toThrow();
      const rows =
        await migrator`SELECT id FROM orgs WHERE clerk_org_id = 'clerk_org_0084_lazy_runtime'`;
      expect(rows.length).toBe(0);
    });
  });

  describe("Clerk organization.* webhook sync (moved to adminDb in this PR)", () => {
    // Minimal fastify stand-in: handlers must reach for `adminDb`.
    // `db` is wired to the runtime role so a handler accidentally left
    // on `fastify.db` fails these assertions instead of passing by
    // aliasing.
    function stubFastify(): FastifyInstance {
      return {
        adminDb: drizzle(migrator) as unknown as Database,
        db: drizzle(runtime) as unknown as Database,
        log: { info() {}, warn() {}, error() {} },
      } as unknown as FastifyInstance;
    }

    it("organization.created inserts through FORCE RLS", async () => {
      await handleClerkEvent(stubFastify(), {
        type: "organization.created",
        data: { id: webhookClerkOrgId, name: "Webhook Org 0084" },
      });
      const rows =
        await migrator`SELECT name, deleted_at FROM orgs WHERE clerk_org_id = ${webhookClerkOrgId}`;
      expect(rows.length).toBe(1);
      expect(rows[0].name).toBe("Webhook Org 0084");
    });

    it("organization.updated rewrites the row", async () => {
      await handleClerkEvent(stubFastify(), {
        type: "organization.updated",
        data: { id: webhookClerkOrgId, name: "Webhook Org 0084 v2" },
      });
      const rows = await migrator`SELECT name FROM orgs WHERE clerk_org_id = ${webhookClerkOrgId}`;
      expect(rows[0].name).toBe("Webhook Org 0084 v2");
    });

    it("organization.deleted soft-deletes the row", async () => {
      await handleClerkEvent(stubFastify(), {
        type: "organization.deleted",
        data: { id: webhookClerkOrgId },
      });
      const rows =
        await migrator`SELECT deleted_at FROM orgs WHERE clerk_org_id = ${webhookClerkOrgId}`;
      expect(rows[0].deleted_at).not.toBeNull();
    });
  });
});
