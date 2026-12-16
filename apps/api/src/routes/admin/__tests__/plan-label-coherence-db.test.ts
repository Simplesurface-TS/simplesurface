// Load apps/api/.env so DATABASE_URL + MIGRATIONS_DATABASE_URL flow
// through. DB-backed integration test — skipped when env is absent
// (CI without a Postgres provision).
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../../db/index.js";
import { fetchOverviewCounts } from "../overview.js";
import { fetchAdminUserRows } from "../users.js";
import { fetchUserHealthPerUserRows } from "../user-health.js";

/**
 * Plan-label-coherence fix — three regressions proved against a real
 * Postgres in one file since they share fixtures and a root cause:
 *
 *   1. The 41-vs-37 Dashboard/Users-page discrepancy: `GET /admin/overview`
 *      counted `users` with no `deleted_at` filter, while the Users page's
 *      "Total users" stat did. A tombstoned (erased) user must not read as
 *      a live one on EITHER surface — this proves both now agree.
 *   2. `GET /admin/users` (the row listing, not just the count) had the
 *      same unfiltered query — an erased user could render as a live row
 *      with its "Deleted user" / deleted-<id>@deleted.invalid tombstone
 *      values (see erase-user.ts Phase 10).
 *   3. `GET /admin/users/health`'s per-user `plan` + `has_purchased` now
 *      come from a `credit_accounts` LEFT JOIN (defaulting to
 *      plan='payg', has_purchased=false for a user with no provisioned
 *      account) instead of a `payments` table re-derivation — proving the
 *      join reads the real values, including the comp-grant case where
 *      `has_purchased` is true with no corresponding `payments` row.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("plan-label-coherence — deleted_at + plan/purchased join", () => {
  // Fixture ids namespaced 'a2c1' (plan-label-coherence) so they sort
  // distinctly and never collide with other suites' fixtures.
  const liveUserId = "00000000-0000-0000-a2c1-00000000001a";
  const erasedUserId = "00000000-0000-0000-a2c1-00000000001b";
  const purchasedTrialUserId = "00000000-0000-0000-a2c1-00000000001c";
  const compGrantUserId = "00000000-0000-0000-a2c1-00000000001d";
  const noAccountUserId = "00000000-0000-0000-a2c1-00000000001e";

  let migrator: ReturnType<typeof postgres>;
  let adminDb: Database;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    adminDb = drizzle(migrator) as unknown as Database;

    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, deleted_at, erased_at) VALUES
        (${liveUserId}, 'live-a2c1@rls.test', 'Live A2C1', 'clerk_live_a2c1', NULL, NULL),
        (${erasedUserId}, ${"deleted-" + erasedUserId + "@deleted.invalid"}, 'Deleted user',
          ${"deleted_" + erasedUserId}, now(), now()),
        (${purchasedTrialUserId}, 'purchased-trial-a2c1@rls.test', 'Purchased Trial A2C1',
          'clerk_purchased_trial_a2c1', NULL, NULL),
        (${compGrantUserId}, 'comp-grant-a2c1@rls.test', 'Comp Grant A2C1',
          'clerk_comp_grant_a2c1', NULL, NULL),
        (${noAccountUserId}, 'no-account-a2c1@rls.test', 'No Account A2C1',
          'clerk_no_account_a2c1', NULL, NULL)
      ON CONFLICT (id) DO NOTHING`;

    await migrator`
      INSERT INTO credit_accounts (owner_type, owner_id, plan, has_purchased) VALUES
        ('user', ${purchasedTrialUserId}, 'trial', true),
        ('user', ${compGrantUserId}, 'individual', true)
      ON CONFLICT DO NOTHING`;
    // noAccountUserId deliberately has no credit_accounts row — proves the
    // LEFT JOIN default (plan='payg', has_purchased=false).
  });

  afterAll(async () => {
    await migrator`
      DELETE FROM credit_accounts WHERE owner_id IN (${purchasedTrialUserId}, ${compGrantUserId})`;
    await migrator`
      DELETE FROM users WHERE id IN (
        ${liveUserId}, ${erasedUserId}, ${purchasedTrialUserId},
        ${compGrantUserId}, ${noAccountUserId})`;
    await migrator.end();
  });

  describe("fetchOverviewCounts (Dashboard 'Users' KPI)", () => {
    it("does not count a tombstoned (erased) user", async () => {
      // `users` is shared with every other DB suite, and vitest runs those files in parallel forks: a user
      // inserted or removed by one of them between this suite's reads moves the live count. So every read below
      // happens on one REPEATABLE READ snapshot, and the counts are compared within it, not against the world.
      const { overview, unfiltered, filtered } = await adminDb.transaction(
        async (tx) => {
          const overview = await fetchOverviewCounts(tx as unknown as Database, 30);
          const rows = await tx.execute<{ unfiltered: string; filtered: string }>(sql`
            SELECT COUNT(*)::bigint AS unfiltered,
                   COUNT(*) FILTER (WHERE deleted_at IS NULL)::bigint AS filtered
            FROM users`);
          const row = (
            Array.isArray(rows) ? rows : (rows as unknown as { rows: typeof rows }).rows
          )[0]!;
          return { overview, unfiltered: Number(row.unfiltered), filtered: Number(row.filtered) };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
      // The erased fixture is in the table but not in the live count.
      expect(unfiltered).toBeGreaterThan(filtered);
      expect(overview.users).toBe(filtered);
    });
  });

  describe("fetchAdminUserRows (Users directory listing)", () => {
    it("excludes the tombstoned user row entirely — an erased user must not appear as live", async () => {
      const rows = await fetchAdminUserRows(adminDb);
      const ids = rows.map((r) => r.id);
      expect(ids).toContain(liveUserId);
      expect(ids).not.toContain(erasedUserId);
    });
  });

  describe("fetchUserHealthPerUserRows (plan + purchased join)", () => {
    it("excludes the tombstoned user", async () => {
      const rows = await fetchUserHealthPerUserRows(adminDb, null, null);
      expect(rows.map((r) => r.id)).not.toContain(erasedUserId);
    });

    it("reads plan='trial' + has_purchased=true for a purchaser still on the trial plan", async () => {
      const rows = await fetchUserHealthPerUserRows(adminDb, null, null);
      const row = rows.find((r) => r.id === purchasedTrialUserId);
      expect(row).toBeDefined();
      expect(row!.plan).toBe("trial");
      expect(row!.has_purchased).toBe(true);
    });

    it("reads has_purchased=true from an admin comp grant (no payments row backs it)", async () => {
      const rows = await fetchUserHealthPerUserRows(adminDb, null, null);
      const row = rows.find((r) => r.id === compGrantUserId);
      expect(row).toBeDefined();
      expect(row!.plan).toBe("individual");
      expect(row!.has_purchased).toBe(true);
      // No row was ever inserted into `payments` for this user — proves
      // the join reads credit_accounts.has_purchased directly rather than
      // re-deriving "paid" from a payments-table lookup.
    });

    it("defaults to plan='payg' (what they will be provisioned as), has_purchased=false for a user with no provisioned account", async () => {
      const rows = await fetchUserHealthPerUserRows(adminDb, null, null);
      const row = rows.find((r) => r.id === noAccountUserId);
      expect(row).toBeDefined();
      expect(row!.plan).toBe("payg");
      expect(row!.has_purchased).toBe(false);
    });
  });
});
