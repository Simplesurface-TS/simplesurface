// DB-backed (skipped without DATABASE_URL; runs in CI's DB job): the cohort firsts are set once and never moved, and
// the cohort CSV + the Today page's counts read them.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import { markCameFrom, markUserFirst } from "../user-firsts.js";
import { fetchCohortRows } from "../admin/cohort-csv.js";
import { fetchUsage } from "../../routes/admin/overview.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("user firsts (migration 0151)", () => {
  // Namespace 'c0f1' (cohort firsts) so the fixtures never collide with other suites'.
  const userId = "00000000-0000-0000-c0f1-000000000001";
  const oldUserId = "00000000-0000-0000-c0f1-000000000002";

  let client: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    db = drizzle(client) as unknown as Database;
    await client`DELETE FROM users WHERE id IN (${userId}, ${oldUserId})`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id, email_verified)
      VALUES (${userId}, 'firsts-c0f1@rls.test', 'Firsts C0F1', 'clerk_u_c0f1', true)`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id, created_at)
      VALUES (${oldUserId}, 'firsts-c0f1-old@rls.test', 'Old C0F1', 'clerk_u_c0f1_old', now() - interval '3 days')`;
  });

  afterAll(async () => {
    await client`DELETE FROM users WHERE id IN (${userId}, ${oldUserId})`;
    await client.end();
  });

  it("sets first_edit_at once and never moves it", async () => {
    expect(await markUserFirst(db, userId, "edit")).toBe(true);
    const [a] = await client`SELECT first_edit_at::text AS t FROM users WHERE id = ${userId}`;
    expect(a.t).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(await markUserFirst(db, userId, "edit")).toBe(false);
    const [b] =
      await client`SELECT first_edit_at::text AS t, first_export_at FROM users WHERE id = ${userId}`;
    expect(b.t).toBe(a.t);
    // The other first is its own column.
    expect(b.first_export_at).toBeNull();
  });

  it("sets first_export_at once and never moves it", async () => {
    expect(await markUserFirst(db, userId, "export")).toBe(true);
    const [a] = await client`SELECT first_export_at::text AS t FROM users WHERE id = ${userId}`;
    expect(a.t).toBeTruthy();
    expect(await markUserFirst(db, userId, "export")).toBe(false);
    const [b] = await client`SELECT first_export_at::text AS t FROM users WHERE id = ${userId}`;
    expect(b.t).toBe(a.t);
  });

  it("sets came_from once, and only for an account made in the last day", async () => {
    expect(await markCameFrom(db, userId, "share")).toBe(true);
    expect(await markCameFrom(db, userId, "direct")).toBe(false);
    const [row] = await client`SELECT came_from FROM users WHERE id = ${userId}`;
    expect(row.came_from).toBe("share");
    expect(await markCameFrom(db, oldUserId, "share")).toBe(false);
  });

  it("the cohort CSV rows and the Today counts read them", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await fetchCohortRows(db, today, today);
    const mine = rows.find((r) => r.user_id === userId);
    expect(mine).toMatchObject({
      email: "firsts-c0f1@rls.test",
      email_confirmed: "true",
      came_from: "share",
      first_question_at: null,
    });
    expect(mine?.first_edit_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(mine?.first_export_at).toMatch(/Z$/);
    // Joined three days ago: outside today's range.
    expect(rows.some((r) => r.user_id === oldUserId)).toBe(false);
    const old = (await fetchCohortRows(db, "2000-01-01", today)).find(
      (r) => r.user_id === oldUserId
    );
    expect(old).toMatchObject({ came_from: "direct", email_confirmed: null, first_edit_at: null });

    const usage = await fetchUsage(db, 1);
    expect(usage.signupsEdited).toBeGreaterThanOrEqual(1);
    expect(usage.signupsExported).toBeGreaterThanOrEqual(1);
    expect(usage.signupsEdited).toBeLessThanOrEqual(usage.signups);
  });
});
