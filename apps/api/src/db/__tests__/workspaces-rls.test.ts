// Load apps/api/.env at test time so DATABASE_URL + MIGRATIONS_DATABASE_URL
// flow through. This file is strictly DB-backed — skipped entirely when
// the vars are absent (CI without a Postgres provision).
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { withRLS } from "../with-rls.js";
import type { Database } from "../index.js";
import { pgErrorCode } from "../pg-error.js";

/**
 * Sprint 7.2 — workspaces table RLS enforcement tests.
 *
 * Uses the same two-URL setup as Sprint 7.1's with-rls tests:
 *   - MIGRATIONS_DATABASE_URL (blitz_migrator, BYPASSRLS) seeds
 *     and tears down fixtures.
 *   - DATABASE_URL (blitz_api_app, NO BYPASSRLS) exercises the
 *     policy the same way a real request would.
 *
 * Four scenarios (matching the Sprint 7.2 acceptance criteria):
 *   1. Positive create — user with active-org X INSERTs a
 *      workspace (org_id=X) and their own membership row in the
 *      SAME withRLS tx. Both rows land; a subsequent SELECT
 *      returns the workspace.
 *   2. Negative cross-org create — user with active-org X
 *      attempts to INSERT a workspace with org_id=Y. The WITH
 *      CHECK rejects with SQLSTATE 42501 (insufficient privilege
 *      / row-level security violation).
 *   3. Cross-org read filtering — user X's SELECT returns only
 *      workspaces they can legitimately see (member-of OR
 *      org_id=active_org). Workspaces in other orgs they're not
 *      members of are filtered out.
 *   4. Lifecycle — the end-to-end POST /workspaces shape: open
 *      withRLS, INSERT workspaces, INSERT workspace_members for
 *      the creator, SELECT to verify both reads through.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * PG SQLSTATE for RLS WITH CHECK violation. `postgres` surfaces
 * this as `err.code === '42501'`. We assert against the code rather
 * than the message because the message text varies by version.
 */
const RLS_VIOLATION_CODE = "42501";

describe.runIf(RUN)("workspaces RLS — policy enforcement", () => {
  // Dedicated fixture ids so this suite can run concurrently with
  // Sprint 7.1's with-rls enforcement tests without colliding.
  const orgXId = "00000000-0000-0000-0000-0000000007a1";
  const orgYId = "00000000-0000-0000-0000-0000000007a2";
  const userXId = "00000000-0000-0000-0000-0000000007a3";
  const userYId = "00000000-0000-0000-0000-0000000007a4";
  // Pre-seeded workspace in org Y (user Y is a member). Used for
  // the cross-org-read test: user X should NOT see this.
  const wsYId = "00000000-0000-0000-0000-0000000007a5";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    // Seed the base actors + one cross-org workspace via the
    // migrator (BYPASSRLS). User X's own workspaces get created
    // via the runtime role inside each test so they exercise the
    // INSERT policy.
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgXId}, 'x_clerk_7a1', 'Org X (7.2 RLS)'),
        (${orgYId}, 'y_clerk_7a2', 'Org Y (7.2 RLS)')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userXId}, 'x7a3@rls.test', 'User X 7.2', 'clerk_x7a3'),
        (${userYId}, 'y7a4@rls.test', 'User Y 7.2', 'clerk_y7a4')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsYId}, 'WS Y (pre-seeded)', ${userYId}, ${orgYId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsYId}, ${userYId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    // Clean up everything this suite wrote, including workspaces
    // created via the runtime role under X's session vars.
    await migrator`
      DELETE FROM workspace_members
      WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_id IN (${userXId}, ${userYId}))`;
    await migrator`DELETE FROM workspaces WHERE owner_id IN (${userXId}, ${userYId})`;
    await migrator`DELETE FROM users WHERE id IN (${userXId}, ${userYId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgXId}, ${orgYId})`;
    await migrator.end();
    await runtime.end();
  });

  it("positive create: user X with active-org X inserts a workspace in org X", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const wsId = "00000000-0000-0000-0000-0000000007b1";

    await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      // INSERT workspaces(org_id = orgX) → WITH CHECK (org_id =
      // app_current_org_id()) → orgX = orgX → true. Allowed.
      const inserted = await tx.execute(sql`
        INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS X positive', ${userXId}, ${orgXId})
        RETURNING id
      `);
      expect(inserted as unknown as Array<{ id: string }>).toHaveLength(1);

      // Insert the creator's membership row in the SAME tx — this
      // mirrors the real POST /workspaces handler and proves the
      // chicken-and-egg of Sprint 7.2 is resolved.
      await tx.execute(sql`
        INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userXId}, 'owner')
      `);

      // Read it back through the policy. USING branch:
      // user_is_workspace_member(X, ws) → true OR org_id=orgX → true.
      const seen = await tx.execute(sql`SELECT id, org_id FROM workspaces WHERE id = ${wsId}`);
      expect(seen as unknown as Array<{ id: string; org_id: string }>).toHaveLength(1);
    });
  });

  it("negative cross-org create: user X with active-org X cannot INSERT workspace(org_id=Y)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const wsId = "00000000-0000-0000-0000-0000000007b2";

    // The transaction MUST roll back. We catch the error and
    // assert the SQLSTATE — withRLS's `db.transaction` will bubble
    // the error up once the rollback completes.
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
        await tx.execute(sql`
          INSERT INTO workspaces (id, name, owner_id, org_id)
          VALUES (${wsId}, 'cross-org attempt', ${userXId}, ${orgYId})
        `);
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).not.toBeNull();
    // drizzle wraps the rejection; pgErrorCode walks `.cause` for the SQLSTATE.
    const code = pgErrorCode(thrown);
    expect(code).toBe(RLS_VIOLATION_CODE);

    // Defensive: no stray row landed even if the test assertion
    // logic ever changed. Verify via migrator (BYPASSRLS so we see
    // everything).
    const stray = (await migrator`
      SELECT id FROM workspaces WHERE id = ${wsId}
    `) as unknown as Array<{ id: string }>;
    expect(stray).toHaveLength(0);
  });

  it("cross-org read filtering: user X with active-org X does NOT see ws in org Y they're not a member of", async () => {
    const db = drizzle(runtime) as unknown as Database;

    // Create a fresh WS X that user X can see, so we can distinguish
    // "policy returned zero rows" from "list was empty overall".
    const wsXId = "00000000-0000-0000-0000-0000000007b3";
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${wsXId}, 'WS X readable', ${userXId}, ${orgXId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES (${wsXId}, ${userXId}, 'owner')
      ON CONFLICT DO NOTHING`;

    const visibleIds = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      const rows = await tx.execute(
        sql`SELECT id FROM workspaces WHERE id IN (${wsXId}, ${wsYId}) ORDER BY id`
      );
      return (rows as unknown as Array<{ id: string }>).map((r) => r.id);
    });

    // Must contain WS X (user is a member + org matches) and must
    // NOT contain WS Y (different org + not a member).
    expect(visibleIds).toContain(wsXId);
    expect(visibleIds).not.toContain(wsYId);
  });

  it("lifecycle: POST /workspaces shape creates workspace + membership atomically under runtime role", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const wsId = "00000000-0000-0000-0000-0000000007b4";

    // This mirrors the real handler in routes/workspaces/index.ts:
    // one withRLS tx, two INSERTs, RETURNING covers the USING check
    // on the first and WITH CHECK on both.
    const workspace = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      const wsInserted = await tx.execute(sql`
        INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS X lifecycle', ${userXId}, ${orgXId})
        RETURNING id, name, org_id, owner_id
      `);
      const wsRow = (
        wsInserted as unknown as Array<{
          id: string;
          name: string;
          org_id: string;
          owner_id: string;
        }>
      )[0];
      expect(wsRow.org_id).toBe(orgXId);
      expect(wsRow.owner_id).toBe(userXId);

      await tx.execute(sql`
        INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userXId}, 'owner')
      `);

      return wsRow;
    });

    // In a FRESH withRLS tx (simulating a subsequent GET /workspaces/:id),
    // the new workspace is readable and the member-list reflects the
    // creator's ownership.
    const readBack = await withRLS(db, { userId: userXId, orgId: orgXId }, async (tx) => {
      const [ws] = (await tx.execute(
        sql`SELECT id, name FROM workspaces WHERE id = ${wsId}`
      )) as unknown as Array<{ id: string; name: string }>;
      const members = (await tx.execute(
        sql`SELECT user_id, role FROM workspace_members WHERE workspace_id = ${wsId}`
      )) as unknown as Array<{ user_id: string; role: string }>;
      return { ws, members };
    });

    expect(readBack.ws?.id).toBe(wsId);
    expect(readBack.members.map((m) => ({ user_id: m.user_id, role: m.role }))).toEqual([
      { user_id: userXId, role: "owner" },
    ]);
    // Suppress unused-var on the captured workspace from the tx.
    expect(workspace.id).toBe(wsId);
  });

  // Sprint 33 — RLS WITH CHECK symmetry regression coverage.
  //
  // Before migration 0031, `workspaces_isolation`'s WITH CHECK only
  // admitted writes when the row's `org_id` matched
  // `app_current_org_id()`. Clerk Prod's "Membership optional"
  // toggle introduced personal-tier sessions where
  // `app_current_org_id()` is NULL, so any UPDATE / DELETE on a
  // workspace by an org-less but member-of-the-workspace user
  // failed with SQLSTATE 42501.
  //
  // 0031 mirrors USING in WITH CHECK (member-of OR org-match).
  // This test exercises the UPDATE path for a personal-tier session.
  // Insert path for `workspaces` itself isn't applicable here —
  // creating a brand-new workspace requires `org_id` and the org
  // branch is the only one that can match on a fresh row (the
  // creator isn't yet a member of a workspace they haven't
  // inserted). Personal-tier UPDATE / DELETE on existing rows is
  // the customer-facing scenario this regression covers.
  it("personal-tier (orgId=null) workspace member CAN UPDATE their workspace (Sprint 33 regression)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const wsId = "00000000-0000-0000-0000-0000000007b5";

    // Seed via migrator (BYPASSRLS) — the workspace exists, user X
    // is a member, but at update time the session has no active org.
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${wsId}, 'WS X personal pre-rename', ${userXId}, ${orgXId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES (${wsId}, ${userXId}, 'owner')
      ON CONFLICT DO NOTHING`;

    const updatedRows = await withRLS(db, { userId: userXId, orgId: null }, async (tx) => {
      return (await tx.execute(sql`
        UPDATE workspaces SET name = 'WS X personal post-rename'
        WHERE id = ${wsId}
        RETURNING id, name
      `)) as unknown as Array<{ id: string; name: string }>;
    });
    expect(updatedRows).toHaveLength(1);
    expect(updatedRows[0].name).toBe("WS X personal post-rename");
  });

  // Defense-in-depth: a personal-tier user who is NOT a member
  // still cannot UPDATE the workspace. Member fallback is the only
  // widening 0031 introduces; non-members remain locked out.
  it("personal-tier (orgId=null) NON-member cannot UPDATE the workspace", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const stranger = "00000000-0000-0000-0000-0000000007a6";

    // Seed the stranger so user_id is a valid FK (no membership row).
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${stranger}, 'stranger7a6@rls.test', 'Stranger', 'clerk_stranger_7a6')
      ON CONFLICT (clerk_user_id) DO NOTHING`;

    // The UPDATE is allowed to silently affect zero rows — Postgres
    // RLS USING clause filters the row out of the update set. Either
    // outcome (filtered or thrown) is acceptable; the load-bearing
    // assertion is "no row was actually changed".
    let thrown: unknown = null;
    try {
      await withRLS(db, { userId: stranger, orgId: null }, async (tx) => {
        await tx.execute(sql`
          UPDATE workspaces SET name = 'stranger rename attempt'
          WHERE id = ${wsYId}
        `);
      });
    } catch (err) {
      thrown = err;
    }
    // Verify via migrator (BYPASSRLS) that wsY's name is unchanged.
    const stillNamed = (await migrator`
      SELECT name FROM workspaces WHERE id = ${wsYId}
    `) as unknown as Array<{ name: string }>;
    expect(stillNamed[0]?.name).toBe("WS Y (pre-seeded)");
    // Whether thrown or silently-no-op, both are correct denials.
    expect(thrown === null || (thrown as { code?: string }).code === "42501").toBe(true);

    // Cleanup the stranger row (cascade through any FK).
    await migrator`DELETE FROM users WHERE id = ${stranger}`;
  });
});
