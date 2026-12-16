/**
 * Sprint 7.1 (reworked for migration 0084) — positive-control for
 * the Clerk webhook handler against a real database.
 *
 * Originally this proved the `organization.created` handler could
 * write `orgs` under the least-privilege runtime role, which worked
 * only because `orgs` had no RLS. Migration 0084 put `orgs` behind
 * FORCE row-level security with no write policy for the runtime
 * role, and the org handlers moved to `fastify.adminDb` (BYPASSRLS).
 * The test now pins the new contract on a real Fastify instance
 * wired like production (runtime `db`, BYPASSRLS `adminDb`): the
 * webhook write lands through FORCE RLS. The negative — the runtime
 * role cannot write `orgs` at all — is pinned in
 * db/__tests__/orgs-rls.test.ts.
 *
 * Isolated in its own file so the non-DB webhook tests (mocked
 * fastify.db) in `clerk.test.ts` don't need to load postgres.js.
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { handleClerkEvent } from "../clerk.js";
import { orgs } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("clerk webhook — org sync via adminDb through FORCE RLS (0084)", () => {
  const TEST_CLERK_ORG_ID = `rls_webhook_${Math.random().toString(36).slice(2, 10)}`;

  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });

  afterAll(async () => {
    await migrator`DELETE FROM orgs WHERE clerk_org_id = ${TEST_CLERK_ORG_ID}`;
    await migrator.end();
    await runtime.end();
  });

  it("organization.created handler writes the orgs row via adminDb", async () => {
    const fastify = Fastify({ logger: false });
    const db = drizzle(runtime) as unknown as Database;
    fastify.decorate("db", db);
    // Production wiring: adminDb is the BYPASSRLS handle. The org
    // handlers write through it since `orgs` gained FORCE RLS (0084).
    fastify.decorate("adminDb", drizzle(migrator) as unknown as Database);

    await handleClerkEvent(fastify, {
      type: "organization.created",
      data: {
        id: TEST_CLERK_ORG_ID,
        name: "RLS Webhook Org",
        slug: "rls-webhook",
        public_metadata: { plan: "team" },
      },
    } as never);

    // Verify via migrator pool.
    const migratorDb = drizzle(migrator) as unknown as Database;
    const rows = await migratorDb
      .select({ name: orgs.name, plan: orgs.plan })
      .from(orgs)
      .where(eq(orgs.clerkOrgId, TEST_CLERK_ORG_ID));
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("RLS Webhook Org");
    expect(rows[0].plan).toBe("team");

    await fastify.close();
  });
});
