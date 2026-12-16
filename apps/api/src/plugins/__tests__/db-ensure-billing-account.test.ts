/**
 * FIXES-AUDIT-2026-07-10 PR 1 (item 4) — the REAL `fastify.ensureUserBillingAccount`
 * decorator (plugins/db.ts:40-50) had never been exercised directly; only its
 * test-harness mirror (test-utils/inject-sse.ts:336) was, so the production
 * decorator could silently drift from the mirror without CI noticing (e.g. the
 * `adminDb` vs `db` handle choice, or the unique-violation swallow) — the
 * BYPASSRLS handle is exactly the part the mirror can't prove, since the test
 * harness's "real DB" mode decorates its own drizzle instances rather than
 * booting the production plugin.
 *
 * This suite registers the ACTUAL `plugins/db.ts` default export on a bare
 * Fastify instance and drives its decorator against real Postgres.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import dbPlugin from "../db.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("plugins/db.ts — real ensureUserBillingAccount decorator", () => {
  const migrator = postgres(process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL!, {
    max: 1,
    idle_timeout: 5,
  });
  const orgId = "00000000-0000-0000-0000-0000000db001";
  const userId = "00000000-0000-0000-0000-0000000db002";
  const clerkOrgId = "clerk_dbplugin_org";
  const clerkUserId = "clerk_dbplugin_user";

  let fastify: FastifyInstance;

  beforeAll(async () => {
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org DBPlugin')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'udbplugin@rls.test', 'DB Plugin User', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;

    fastify = Fastify({ logger: false });
    await fastify.register(dbPlugin);
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId})`;
    await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await fastify.close();
  });

  it("provisions a real credit_accounts row via the BYPASSRLS handle", async () => {
    await fastify.ensureUserBillingAccount(userId);

    const rows = await migrator<{ id: string; plan: string; balanceCredits: number }[]>`
      SELECT id, plan, balance_credits AS "balanceCredits" FROM credit_accounts
      WHERE owner_type = 'user' AND owner_id = ${userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.plan).toBe("payg");
    expect(Number(rows[0]!.balanceCredits)).toBeGreaterThan(0);
  });

  it("is idempotent — a second call swallows the unique violation and leaves one row", async () => {
    await fastify.ensureUserBillingAccount(userId);
    await fastify.ensureUserBillingAccount(userId);

    const rows = await migrator<{ id: string }[]>`
      SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    expect(rows).toHaveLength(1);
  });
});
