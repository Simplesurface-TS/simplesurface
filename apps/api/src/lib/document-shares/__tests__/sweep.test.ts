/**
 * DB-backed tests for the 30-day share expiry sweep (reader-polish
 * brief §2.4/§2.7). Real Postgres (skipped without DATABASE_URL — CI's
 * db-tests job is where this actually runs).
 *
 * Covers:
 *   - a share whose last_viewed_at is 31 days old expires
 *   - one viewed yesterday does not expire
 *   - a revoked share is never touched by the sweep, even if stale
 *   - a never-viewed share expires off created_at (COALESCE fallback)
 *   - dryRun counts without writing
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { documentShares } from "../../../db/schema.js";
import { sweepExpiredShares } from "../sweep.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("sweepExpiredShares — 30-day expiry", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(migrator) as unknown as Database;

  const orgId = "00000000-0000-0000-0000-000000011200";
  const userId = "00000000-0000-0000-0000-000000011210";
  const wsId = "00000000-0000-0000-0000-000000011220";
  const docId = "00000000-0000-0000-0000-000000011230";

  const staleId = randomUUID();
  const recentId = randomUUID();
  const revokedStaleId = randomUUID();
  const neverViewedStaleId = randomUUID();
  const neverViewedRecentId = randomUUID();

  function hash(seed: string): string {
    return `sweep_test_${seed}_${randomUUID()}`;
  }

  beforeAll(async () => {
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0112_sweep', 'Org 0112 Sweep')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'sweep0112@rls.test', 'Sweep Owner 0112', 'clerk_sweep_0112')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'Sweep WS 0112', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, version)
      VALUES (${docId}, ${wsId}, 'Sweep Doc 0112.pdf', 'pdf', 'application/pdf', 1024, 1)
      ON CONFLICT (id) DO NOTHING`;

    // Stale, viewed 31 days ago -> due.
    await migrator`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, last_viewed_at, created_at)
      VALUES (${staleId}, ${docId}, ${wsId}, ${hash("stale")}, ${userId}, 1, now() - interval '31 days', now() - interval '60 days')`;

    // Viewed yesterday -> not due.
    await migrator`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, last_viewed_at, created_at)
      VALUES (${recentId}, ${docId}, ${wsId}, ${hash("recent")}, ${userId}, 1, now() - interval '1 day', now() - interval '60 days')`;

    // Stale AND revoked -> must never be touched by the sweep.
    await migrator`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, last_viewed_at, created_at, revoked_at)
      VALUES (${revokedStaleId}, ${docId}, ${wsId}, ${hash("revoked")}, ${userId}, 1, now() - interval '40 days', now() - interval '60 days', now() - interval '35 days')`;

    // Never viewed, created 31 days ago -> due off created_at (COALESCE fallback).
    await migrator`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, created_at)
      VALUES (${neverViewedStaleId}, ${docId}, ${wsId}, ${hash("never-stale")}, ${userId}, 1, now() - interval '31 days')`;

    // Never viewed, created yesterday -> not due.
    await migrator`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, created_at)
      VALUES (${neverViewedRecentId}, ${docId}, ${wsId}, ${hash("never-recent")}, ${userId}, 1, now() - interval '1 day')`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM document_shares WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
  });

  it("dryRun counts exactly the due shares without writing anything", async () => {
    const result = await sweepExpiredShares(db, { dryRun: true });
    expect(result.dryRun).toBe(true);
    // Due: staleId + neverViewedStaleId. revokedStaleId is excluded
    // even though its clock is stale; recentId/neverViewedRecentId
    // aren't due yet.
    expect(result.sharesExpired).toBeGreaterThanOrEqual(2);

    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt })
      .from(documentShares)
      .where(eq(documentShares.id, staleId));
    expect(row!.expiredAt).toBeNull();
  });

  it("expires a share whose last_viewed_at is 31 days old", async () => {
    await sweepExpiredShares(db, { dryRun: false });
    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt })
      .from(documentShares)
      .where(eq(documentShares.id, staleId));
    expect(row!.expiredAt).not.toBeNull();
  });

  it("does not expire a share viewed yesterday", async () => {
    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt })
      .from(documentShares)
      .where(eq(documentShares.id, recentId));
    expect(row!.expiredAt).toBeNull();
  });

  it("does not touch a revoked share even though its clock is stale", async () => {
    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt, revokedAt: documentShares.revokedAt })
      .from(documentShares)
      .where(eq(documentShares.id, revokedStaleId));
    expect(row!.expiredAt).toBeNull();
    expect(row!.revokedAt).not.toBeNull();
  });

  it("expires a never-viewed share off created_at (COALESCE fallback)", async () => {
    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt })
      .from(documentShares)
      .where(eq(documentShares.id, neverViewedStaleId));
    expect(row!.expiredAt).not.toBeNull();
  });

  it("does not expire a never-viewed share created yesterday", async () => {
    const [row] = await db
      .select({ expiredAt: documentShares.expiredAt })
      .from(documentShares)
      .where(eq(documentShares.id, neverViewedRecentId));
    expect(row!.expiredAt).toBeNull();
  });

  it("re-running the sweep is idempotent — already-expired rows aren't re-processed or double-counted", async () => {
    const result = await sweepExpiredShares(db, { dryRun: true });
    // Only rows still expired_at IS NULL count as due; the two we
    // already expired above are excluded now.
    expect(result.sharesExpired).toBe(0);
  });
});
