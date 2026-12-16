/**
 * Org credit pool helpers — Phase 5.
 *
 * Per-seat caps against the shared org pool (the $5K/yr plan). Reads
 * (`getSeatCap`, `getOrgCycleSpend`) run under the runtime RLS — an org
 * member may read their org's caps + the org account's ledger rows.
 * `setSeatCap` is a privileged admin write (BYPASSRLS handle).
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditLedger, orgSeatCaps } from "../../db/schema.js";

/** Start of the current calendar-month cycle (UTC) — matches the bundle model. */
export function currentCycleStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** A user's monthly seat cap against their org, or null if none set. */
export async function getSeatCap(
  tx: Database,
  args: { orgId: string; userId: string }
): Promise<number | null> {
  const rows = await tx
    .select({ cap: orgSeatCaps.monthlyCapCredits })
    .from(orgSeatCaps)
    .where(and(eq(orgSeatCaps.orgId, args.orgId), eq(orgSeatCaps.userId, args.userId)))
    .limit(1);
  return rows[0]?.cap ?? null;
}

/**
 * Credits this user has spent against the org pool this cycle (>= 0).
 * Debits store negative `credits`, so the positive spend is `-SUM`.
 */
export async function getOrgCycleSpend(
  tx: Database,
  args: { accountId: string; userId: string; cycleStart?: Date }
): Promise<number> {
  const cycleStart = args.cycleStart ?? currentCycleStart();
  const rows = await tx
    .select({ spent: sql<string>`COALESCE(-SUM(${creditLedger.credits}), 0)` })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.accountId, args.accountId),
        eq(creditLedger.spentByUserId, args.userId),
        eq(creditLedger.kind, "debit"),
        gte(creditLedger.createdAt, cycleStart)
      )
    );
  return Number(rows[0]?.spent ?? 0);
}

/**
 * Set (or update) a user's monthly seat cap for an org. Privileged —
 * pass a BYPASSRLS handle (adminDb). Idempotent upsert on (org, user).
 */
export async function setSeatCap(
  db: Database,
  args: { orgId: string; userId: string; monthlyCap: number }
): Promise<void> {
  await db
    .insert(orgSeatCaps)
    .values({ orgId: args.orgId, userId: args.userId, monthlyCapCredits: args.monthlyCap })
    .onConflictDoUpdate({
      target: [orgSeatCaps.orgId, orgSeatCaps.userId],
      set: { monthlyCapCredits: args.monthlyCap, updatedAt: new Date() },
    });
}

/**
 * Clear a user's seat cap — returns them to pooled (draws freely from
 * the org pool, no personal ceiling). `monthly_cap_credits` is NOT NULL
 * on this table, so "cleared" means no row, not a null value; deleting
 * the row makes `getSeatCap` return null again, which is exactly the
 * pooled/no-cap reading the enforcement gate and this helper share.
 * Privileged — pass a BYPASSRLS handle (adminDb). Idempotent: clearing
 * an already-uncapped member deletes zero rows.
 */
export async function clearSeatCap(
  db: Database,
  args: { orgId: string; userId: string }
): Promise<void> {
  await db
    .delete(orgSeatCaps)
    .where(and(eq(orgSeatCaps.orgId, args.orgId), eq(orgSeatCaps.userId, args.userId)));
}
