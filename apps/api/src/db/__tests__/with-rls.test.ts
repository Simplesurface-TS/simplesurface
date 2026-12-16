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

/**
 * Sprint 7.1 — RLS enforcement tests.
 *
 * Two URLs in play:
 *
 *   - DATABASE_URL                 → least-privilege runtime role
 *                                    (blitz_api_app in dev). RLS
 *                                    policies actually fire.
 *   - MIGRATIONS_DATABASE_URL      → elevated migrator role
 *                                    (blitz_migrator in dev). Used to
 *                                    seed fixtures without tripping
 *                                    over RLS.
 *
 * When the runtime URL is missing we skip the whole file — this is
 * a DB-integration suite, not a pure-unit one. The migrator URL
 * falls back to DATABASE_URL on machines that haven't split the
 * two yet; tests still run but cross-org enforcement becomes a
 * no-op (see the defensive bypass-detect at the top of each test).
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 forces this DB-integration file to
// skip even when DATABASE_URL is set in `apps/api/.env`. Local devs
// who have the env pointed at a Postgres they aren't running can opt
// out without unsetting their dev URL. CI behaviour unchanged
// (DATABASE_URL is unset there → RUN=false anyway).
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("withRLS — session variable plumbing", () => {
  it("sets both app.current_user_id and app.current_org_id inside the transaction", async () => {
    const client = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const db = drizzle(client) as unknown as Database;
    const userId = "00000000-0000-0000-0000-00000000a001";
    const orgId = "00000000-0000-0000-0000-00000000a002";

    const result = await withRLS(db, { userId, orgId }, async (tx) => {
      const rows = await tx.execute(sql`
        SELECT
          NULLIF(current_setting('app.current_user_id', true), '') AS user_id,
          NULLIF(current_setting('app.current_org_id', true), '')  AS org_id
      `);
      const row = (rows as unknown as Array<Record<string, unknown>>)[0];
      return { user_id: row?.user_id ?? null, org_id: row?.org_id ?? null };
    });

    expect(result.user_id).toBe(userId);
    expect(result.org_id).toBe(orgId);
    await client.end();
  });

  it("sets user_id but leaves org_id empty when orgId is null", async () => {
    const client = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const db = drizzle(client) as unknown as Database;
    const userId = "00000000-0000-0000-0000-00000000a003";

    const result = await withRLS(db, { userId, orgId: null }, async (tx) => {
      const rows = await tx.execute(sql`
        SELECT
          NULLIF(current_setting('app.current_user_id', true), '') AS user_id,
          NULLIF(current_setting('app.current_org_id', true), '')  AS org_id
      `);
      const row = (rows as unknown as Array<Record<string, unknown>>)[0];
      return { user_id: row?.user_id ?? null, org_id: row?.org_id ?? null };
    });

    expect(result.user_id).toBe(userId);
    expect(result.org_id).toBeNull();
    await client.end();
  });

  it("clears the session variables after the transaction ends (no leak)", async () => {
    const client = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const db = drizzle(client) as unknown as Database;
    await withRLS(db, { userId: "aaaa", orgId: "bbbb" }, async () => {
      /* no-op */
    });
    const rows = (await client`SELECT
      NULLIF(current_setting('app.current_user_id', true), '') AS u,
      NULLIF(current_setting('app.current_org_id', true), '')  AS o`) as unknown as Array<{
      u: string | null;
      o: string | null;
    }>;
    expect(rows[0].u).toBeNull();
    expect(rows[0].o).toBeNull();
    await client.end();
  });
});

/* ── End-to-end enforcement under the runtime role ─────────── */

/**
 * Sprint 7.1 removed the BYPASSRLS from the runtime role; these
 * tests should no longer print the "enforcement check skipped"
 * notice. They instead:
 *   - Seed two orgs + two users + two workspaces + two canvas rows
 *     via the MIGRATOR role.
 *   - Assert that unscoped queries (no session vars) return zero rows.
 *   - Assert that scoped queries under the runtime role see only
 *     their own org's data.
 *   - Assert that the runtime role has no BYPASSRLS (defensive:
 *     if a future setup accidentally grants it, this test fails loud).
 */
describe.runIf(RUN)("RLS cross-org enforcement (runtime role)", () => {
  const orgXId = "00000000-0000-0000-0000-00000000b001";
  const orgYId = "00000000-0000-0000-0000-00000000b002";
  const userXId = "00000000-0000-0000-0000-00000000b003";
  const userYId = "00000000-0000-0000-0000-00000000b004";
  const wsXId = "00000000-0000-0000-0000-00000000b005";
  const wsYId = "00000000-0000-0000-0000-00000000b006";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });

    // Seed fixtures as the migrator (BYPASSRLS).
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgXId}, 'x_clerk', 'Org X'),
        (${orgYId}, 'y_clerk', 'Org Y')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userXId}, 'x@rls.test', 'User X', 'clerk_x_test'),
        (${userYId}, 'y@rls.test', 'User Y', 'clerk_y_test')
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
    await migrator`
      INSERT INTO canvas_states (workspace_id, user_id, blocks, connections, updated_by) VALUES
        (${wsXId}, ${userXId}, '[]'::jsonb, '[]'::jsonb, ${userXId}),
        (${wsYId}, ${userYId}, '[]'::jsonb, '[]'::jsonb, ${userYId})
      ON CONFLICT (workspace_id, user_id) DO NOTHING`;
  });

  afterAll(async () => {
    // Order matters (FK cleanup).
    await migrator`DELETE FROM canvas_states WHERE workspace_id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsXId}, ${wsYId})`;
    await migrator`DELETE FROM users WHERE id IN (${userXId}, ${userYId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgXId}, ${orgYId})`;
    await migrator.end();
    await runtime.end();
  });

  it("the runtime role does NOT bypass RLS", async () => {
    const rows = (await runtime`
      SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user
    `) as unknown as Array<{ rolbypassrls: boolean }>;
    expect(rows[0]?.rolbypassrls).toBe(false);
  });

  it("unscoped query under runtime role returns zero canvas_states rows (RLS rejects)", async () => {
    const rows = (await runtime`SELECT count(*)::int AS n FROM canvas_states`) as unknown as Array<{
      n: number;
    }>;
    expect(rows[0].n).toBe(0);
  });

  it("user X with org X session vars sees only WS X's canvas (positive control)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const seen = await withRLS(db, { userId: userXId, orgId: orgXId }, (tx) =>
      tx.execute(sql`SELECT workspace_id FROM canvas_states ORDER BY workspace_id`)
    );
    const ids = (seen as unknown as Array<{ workspace_id: string }>).map((r) => r.workspace_id);
    expect(ids).toEqual([wsXId]);
  });

  it("user Y with org Y session vars sees only WS Y's canvas", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const seen = await withRLS(db, { userId: userYId, orgId: orgYId }, (tx) =>
      tx.execute(sql`SELECT workspace_id FROM canvas_states ORDER BY workspace_id`)
    );
    const ids = (seen as unknown as Array<{ workspace_id: string }>).map((r) => r.workspace_id);
    expect(ids).toEqual([wsYId]);
  });

  it("user X with active-org = Y sees only their own memberships, never org Y's workspaces (members only, 0130)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    // Until migration 0130 the USING clause also admitted every workspace of the session's org, so user X acting under
    // org Y saw WS Y too. Members only now: the active org grants nothing, membership is the one rule.
    const seen = await withRLS(db, { userId: userXId, orgId: orgYId }, (tx) =>
      tx.execute(sql`SELECT workspace_id FROM canvas_states ORDER BY workspace_id`)
    );
    const ids = (seen as unknown as Array<{ workspace_id: string }>).map((r) => r.workspace_id);
    expect(ids).toEqual([wsXId]);
  });

  it("attacker (random user + random org) sees zero rows (full cross-org denial)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    // Simulate a user with neither membership nor org match — an
    // attacker impersonating a random UUID under a different org.
    const attackerUserId = "00000000-0000-0000-0000-00000000baad";
    const attackerOrgId = "00000000-0000-0000-0000-00000000beef";
    const seen = await withRLS(db, { userId: attackerUserId, orgId: attackerOrgId }, (tx) =>
      tx.execute(sql`SELECT workspace_id FROM canvas_states`)
    );
    expect(seen).toHaveLength(0);
  });
});

/* ── Positive control for the create-and-read pattern ───────── */

describe.runIf(RUN)("create-and-read under runtime role", () => {
  // Uses its OWN fixture so it can tear down cleanly without
  // colliding with the enforcement suite above.
  const orgId = "00000000-0000-0000-0000-00000000c001";
  const userId = "00000000-0000-0000-0000-00000000c002";
  const wsId = "00000000-0000-0000-0000-00000000c003";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    // Seed the org + user via the migrator. Post-Sprint-7.2 the
    // workspace + membership can also be created through the
    // runtime role (exercised in workspaces-rls.test.ts); for this
    // suite we pre-seed them via the migrator to keep the focus on
    // canvas_states enforcement without coupling to the workspaces
    // INSERT policy.
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'c_clerk', 'Org C')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'c@rls.test', 'User C', 'clerk_c_test')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS C', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM canvas_states WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  it("runtime role inserts + selects canvas_states for its own workspace inside withRLS", async () => {
    const db = drizzle(runtime) as unknown as Database;
    // Insert + read back in the same transaction so both operations
    // share the session variable context. Real handlers do the same.
    await withRLS(db, { userId, orgId }, async (tx) => {
      await tx.execute(sql`
        INSERT INTO canvas_states (workspace_id, user_id, blocks, connections, updated_by)
        VALUES (${wsId}, ${userId}, '[]'::jsonb, '[]'::jsonb, ${userId})
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET updated_at = now()
      `);
      const seen = await tx.execute(
        sql`SELECT workspace_id FROM canvas_states WHERE workspace_id = ${wsId}`
      );
      expect(seen as unknown as Array<{ workspace_id: string }>).toHaveLength(1);
    });
  });
});
