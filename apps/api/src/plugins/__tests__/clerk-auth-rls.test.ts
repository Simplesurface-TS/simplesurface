/**
 * Sprint 7.1 — positive-control test for the Clerk lazy-upsert
 * under the least-privilege runtime role.
 *
 * The separate file (vs the existing mocked clerk-auth.test.ts) is
 * intentional: this one hits real Postgres via `DATABASE_URL` and
 * only runs when that var is set. `upsertUserFromClerk` writes to
 * `users` (no RLS today) but the test proves two contracts:
 *
 *   1. The `blitz_api_app` role has INSERT privilege on `users`
 *      despite not being the table owner.
 *   2. The ON CONFLICT DO NOTHING + RETURNING shape still
 *      single-round-trips for brand-new rows.
 *
 * A future sprint that enables RLS on `users` will need to extend
 * this test — today the absence of RLS on `users` is exactly what
 * keeps the user lazy-upsert path unblocked. (`orgs` gained FORCE
 * RLS in migration 0084; its lazy upsert moved to `fastify.adminDb`
 * and is pinned in db/__tests__/orgs-rls.test.ts.)
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { upsertUserFromClerk } from "../clerk-auth.js";
import { CURRENT_LEGAL_VERSION, recordLegalConsent } from "../../lib/legal-consent.js";
import { users } from "../../db/schema.js";
import type { Database } from "../../db/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("clerk-auth — lazy-upsert under least-privilege role", () => {
  // Unique clerk_user_id per run so the INSERT branch is exercised
  // on every run without fighting a prior row.
  const TEST_CLERK_ID = `rls_test_${Math.random().toString(36).slice(2, 10)}`;
  // Sprint 33 — a SECOND clerk_user_id for the cutover-relink test.
  // Simulates the same email being re-issued a fresh Clerk identity
  // (Dev → Prod cutover, or any future provider migration).
  const RELINK_CLERK_ID_B = `rls_relink_${Math.random().toString(36).slice(2, 10)}`;
  const RELINK_EMAIL = `relink_${Math.random().toString(36).slice(2, 10)}@rls.test`;

  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });

  afterAll(async () => {
    // Clean up the test users — migrator has DELETE privilege.
    await migrator`DELETE FROM users WHERE clerk_user_id = ${TEST_CLERK_ID}`;
    await migrator`DELETE FROM users WHERE email = ${RELINK_EMAIL}`;
    await migrator.end();
    await runtime.end();
  });

  it("creates a new users row on first call + reads it back on second call", async () => {
    const db = drizzle(runtime) as unknown as Database;

    // First call: inserts.
    const first = await upsertUserFromClerk(db, {
      clerkUserId: TEST_CLERK_ID,
      email: `${TEST_CLERK_ID}@rls.test`,
      displayName: "RLS Test User",
    });
    expect(first.clerkUserId).toBe(TEST_CLERK_ID);
    expect(first.email).toBe(`${TEST_CLERK_ID}@rls.test`);

    // Second call: ON CONFLICT DO NOTHING → empty returning → falls
    // through to SELECT. Must return the SAME id.
    const second = await upsertUserFromClerk(db, {
      clerkUserId: TEST_CLERK_ID,
      email: `${TEST_CLERK_ID}@rls.test`,
      displayName: "RLS Test User",
    });
    expect(second.id).toBe(first.id);

    // Independent verification via the migrator pool: exactly one row.
    const migratorDb = drizzle(migrator) as unknown as Database;
    const rows = await migratorDb
      .select({ id: users.id })
      .from(users)
      .where(eq(users.clerkUserId, TEST_CLERK_ID));
    expect(rows).toHaveLength(1);
  });

  // Sprint 33 (Clerk Prod cutover) — when an existing users row has
  // an email that matches the incoming auth but its clerk_user_id is
  // STALE (e.g. Dev → Prod cutover re-issued a fresh identity), the
  // upsert must re-link the row to the new clerk_user_id rather than
  // 500 on the email unique constraint. This is the bug that broke
  // the post-cutover dashboard and is fixed by the email-conflict
  // re-link branch in upsertUserFromClerk.
  it("re-links an existing row when the email matches but clerk_user_id is new", async () => {
    const db = drizzle(runtime) as unknown as Database;

    // Seed a row with Clerk ID A and the canonical email.
    const a = await upsertUserFromClerk(db, {
      clerkUserId: `${RELINK_CLERK_ID_B}_orig`,
      email: RELINK_EMAIL,
      displayName: "Relink Test User",
    });
    expect(a.email).toBe(RELINK_EMAIL);

    // Sign in as Clerk ID B with the SAME email — this is the
    // post-cutover shape. Must NOT throw a unique-violation; must
    // return a row whose clerk_user_id is now B.
    const b = await upsertUserFromClerk(db, {
      clerkUserId: RELINK_CLERK_ID_B,
      email: RELINK_EMAIL,
      displayName: "Relink Test User",
    });
    expect(b.id).toBe(a.id); // same row, re-linked
    expect(b.clerkUserId).toBe(RELINK_CLERK_ID_B);
    expect(b.email).toBe(RELINK_EMAIL);

    // Independent verification: exactly one row, with clerk_id = B.
    const migratorDb = drizzle(migrator) as unknown as Database;
    const rows = await migratorDb
      .select({ id: users.id, clerkUserId: users.clerkUserId })
      .from(users)
      .where(eq(users.email, RELINK_EMAIL));
    expect(rows).toHaveLength(1);
    expect(rows[0].clerkUserId).toBe(RELINK_CLERK_ID_B);
  });

  // Launch blocker 3: sign-up consent is written by the auth hook on the
  // runtime role. Prove the write lands (privilege, no RLS surprise) and
  // that a later value never overwrites the first.
  it("records sign-up consent on the runtime role, once, never overwritten", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const clerkId = `${TEST_CLERK_ID}_consent`;
    const created = await upsertUserFromClerk(db, {
      clerkUserId: clerkId,
      email: `${clerkId}@rls.test`,
      displayName: "Consent Test User",
    });
    expect(created.created).toBe(true);
    try {
      const first = new Date("2026-10-21T09:00:00Z");
      expect(await recordLegalConsent(db, { userId: created.id }, first)).toBe(true);
      await recordLegalConsent(db, { clerkUserId: clerkId }, new Date("2026-10-22T09:00:00Z"));

      const [row] = await migrator<
        { legal_accepted_at: Date | null; legal_version: string | null }[]
      >`SELECT legal_accepted_at, legal_version FROM users WHERE id = ${created.id}`;
      expect(new Date(row!.legal_accepted_at!).toISOString()).toBe(first.toISOString());
      expect(row!.legal_version).toBe(CURRENT_LEGAL_VERSION);
    } finally {
      await migrator`DELETE FROM users WHERE clerk_user_id = ${clerkId}`;
    }
  });
});
