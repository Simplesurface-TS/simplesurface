/**
 * Org seat-cap helpers — real-DB integration test (migration 0053).
 *
 * `setSeatCap`/`getSeatCap`/`clearSeatCap` back the Org Console's
 * per-member cap editor (PR2). The load-bearing invariant: a cleared
 * cap returns the member to POOLED (`getSeatCap` → null), never to
 * zero — `monthly_cap_credits` is NOT NULL, so "cleared" must be a row
 * DELETE, not a null value. Zero is a real, distinct state (blocked
 * entirely).
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), same as the other
 * real-DB integration tests in this codebase.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import { clearSeatCap, getSeatCap, setSeatCap } from "../org.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("org seat caps — set/get/clear round-trip", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;

  const suffix = Math.random().toString(36).slice(2, 10);
  const orgId = randomUUID();
  const clerkOrgId = `seatcap_org_${suffix}`;
  const userId = randomUUID();
  const clerkUserId = `seatcap_user_${suffix}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, ${`${clerkUserId}@test.local`}, 'Seat Cap Test', ${clerkUserId})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${orgId}, ${clerkOrgId}, 'Seat Cap Org Test', 'org', false)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM org_seat_caps WHERE org_id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
  });

  it("no cap set → pooled (null), not zero", async () => {
    const cap = await getSeatCap(migratorDb, { orgId, userId });
    expect(cap).toBeNull();
  });

  it("setSeatCap sets a cap, idempotently updating on replay", async () => {
    await setSeatCap(migratorDb, { orgId, userId, monthlyCap: 500 });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBe(500);

    await setSeatCap(migratorDb, { orgId, userId, monthlyCap: 750 });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBe(750);
  });

  it("setSeatCap to 0 is a distinct, real state — blocked, not pooled", async () => {
    await setSeatCap(migratorDb, { orgId, userId, monthlyCap: 0 });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBe(0);
  });

  it("clearSeatCap returns the member to pooled (null), never zero", async () => {
    await setSeatCap(migratorDb, { orgId, userId, monthlyCap: 500 });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBe(500);

    await clearSeatCap(migratorDb, { orgId, userId });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBeNull();
  });

  it("clearSeatCap on an already-uncapped member is a no-op", async () => {
    await clearSeatCap(migratorDb, { orgId, userId });
    await clearSeatCap(migratorDb, { orgId, userId });
    expect(await getSeatCap(migratorDb, { orgId, userId })).toBeNull();
  });
});
