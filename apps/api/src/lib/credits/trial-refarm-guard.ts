/**
 * #24 — trial re-farming guard.
 *
 * CEO ruling: erasing an account and re-signing-up with the same email
 * must not mint a second free trial. `eraseUser` records a hash of the
 * original email here (14-day expiry); `provisionAccount` checks it
 * before seeding a fresh trial grant. A hit suppresses the initial
 * credits — the account still provisions, it just starts at zero.
 *
 * The hash is a plain, deterministic SHA-256 of the normalized email —
 * not salted/peppered. It only needs to answer "does this email match
 * one we saw erase within the window," and the table holds nothing else
 * identifying; a pepper would add no real protection here since the
 * table's only consumer is our own provisioning code, not a public
 * lookup surface.
 */
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Database } from "../../db/index.js";
import { erasedTrialMarkers } from "../../db/schema.js";

export const TRIAL_REFARM_GUARD_WINDOW_DAYS = 14;
const DAY_MS = 86_400_000;

export function hashEmailForRefarmGuard(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Record a re-farming guard for the given (original, pre-tombstone)
 * email. Called inside `eraseUser`'s transaction — must be given the
 * same `tx` handle so a rollback undoes the marker along with the rest
 * of the erasure.
 */
export async function recordTrialRefarmGuard(db: Database, email: string): Promise<void> {
  const now = new Date();
  await db.insert(erasedTrialMarkers).values({
    emailHash: hashEmailForRefarmGuard(email),
    createdAt: now,
    expiresAt: new Date(now.getTime() + TRIAL_REFARM_GUARD_WINDOW_DAYS * DAY_MS),
  });
}

/**
 * True if this email erased an account within the last
 * `TRIAL_REFARM_GUARD_WINDOW_DAYS` days. Called from `provisionAccount`
 * before seeding a trial grant.
 */
export async function isTrialRefarmBlocked(db: Database, email: string): Promise<boolean> {
  const hash = hashEmailForRefarmGuard(email);
  const rows = await db
    .select({ id: erasedTrialMarkers.id })
    .from(erasedTrialMarkers)
    .where(
      and(eq(erasedTrialMarkers.emailHash, hash), gt(erasedTrialMarkers.expiresAt, sql`now()`))
    )
    .limit(1);
  return rows.length > 0;
}

export interface RefarmGuardSweepResult {
  dryRun: boolean;
  /** Markers past their expiry, matched by this sweep. */
  expired: number;
  /** Markers actually deleted this run (0 on a dry run). */
  deleted: number;
}

/**
 * Sweep expired guard markers. Reuses the existing daily erasure cron's
 * schedule/auth machinery (routes/internal/erase-deleted-users.ts calls
 * this alongside `runErasureSweep`) rather than a new Cloud Scheduler
 * job — a separate concern from erasure completion, same cadence.
 * "Provably deleting": the caller logs `expired`/`deleted` so a sweep
 * that silently stopped running would show up as a stuck count, not
 * nothing.
 */
export async function sweepExpiredTrialRefarmGuards(
  db: Database,
  { dryRun }: { dryRun: boolean }
): Promise<RefarmGuardSweepResult> {
  if (dryRun) {
    const countRows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(erasedTrialMarkers)
      .where(lt(erasedTrialMarkers.expiresAt, sql`now()`));
    return { dryRun: true, expired: countRows[0]?.count ?? 0, deleted: 0 };
  }

  const deleted = await db
    .delete(erasedTrialMarkers)
    .where(lt(erasedTrialMarkers.expiresAt, sql`now()`))
    .returning({ id: erasedTrialMarkers.id });
  return { dryRun: false, expired: deleted.length, deleted: deleted.length };
}
