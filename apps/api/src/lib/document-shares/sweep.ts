/**
 * 30-day share expiry sweep (reader-polish brief §2.4). Extracted from
 * `routes/internal/sweep-expired-shares.ts` so the expiry logic is
 * DB-testable directly — same split as
 * `lib/credits/bundle-grants.ts`'s `sweepAllExpiredBundleGrants`,
 * which the route-level cron handler also just calls.
 *
 * A share expires once it's gone 30 days with no view. The clock is
 * `last_viewed_at`, falling back to `created_at` for a link nobody
 * ever opened — never `created_at` alone, so an actively-viewed link
 * doesn't expire mid-use. Revoked rows are excluded from the WHERE
 * clause entirely: expiry and revocation are separate states, and a
 * deliberately-killed link can never come back via this sweep.
 */
import { and, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { documentShares } from "../../db/schema.js";
import { SHARE_IDLE_EXPIRY_DAYS } from "./expiry.js";

export interface SweepExpiredSharesResult {
  dryRun: boolean;
  sharesExpired: number;
}

export async function sweepExpiredShares(
  db: Database,
  opts: { dryRun?: boolean } = {}
): Promise<SweepExpiredSharesResult> {
  const dryRun = opts.dryRun ?? false;

  const dueCondition = and(
    isNull(documentShares.expiredAt),
    isNull(documentShares.revokedAt),
    lt(
      sql`coalesce(${documentShares.lastViewedAt}, ${documentShares.createdAt})`,
      sql.raw(`now() - interval '${SHARE_IDLE_EXPIRY_DAYS} days'`)
    )
  );

  if (dryRun) {
    const due = await db.select({ id: documentShares.id }).from(documentShares).where(dueCondition);
    return { dryRun: true, sharesExpired: due.length };
  }

  const swept = await db
    .update(documentShares)
    .set({ expiredAt: sql`now()` })
    .where(dueCondition)
    .returning({ id: documentShares.id });

  return { dryRun: false, sharesExpired: swept.length };
}
