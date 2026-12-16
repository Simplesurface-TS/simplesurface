/**
 * Sign-up consent to the Terms and Privacy Policy (launch blocker 3, code
 * side, 21 Oct 2026 audit).
 *
 * The tick box itself is Clerk's "Require express consent to legal
 * documents" setting on the hosted <SignUp /> (a Clerk dashboard toggle,
 * not code). When it is on, Clerk stamps `legal_accepted_at` (epoch
 * millis) on the Clerk user. We keep our own copy on the users row:
 *   users.legal_accepted_at  when the person ticked the box
 *   users.legal_version      which edition of the documents they saw
 * (migration 0124). Written by:
 *   - plugins/clerk-auth.ts, on the request that creates the users row;
 *   - routes/webhooks/clerk.ts, on user.created / user.updated, for a
 *     row that already exists and has no record yet;
 *   - routes/user-account/consent.ts, when the person ticks our own
 *     consent step.
 * The Clerk paths only ever fill an empty record: Clerk's timestamp is the
 * sign-up tick, for whatever edition was current then. Only our own step
 * replaces a record, and only one for an older edition (`replaceOutdated`):
 * LEG1, 30 Oct 2026, so a person who agreed to an older edition is asked
 * once to agree to the current one.
 * With the Clerk toggle off, Clerk sends no timestamp and the columns
 * stay NULL (the auth plugin logs it).
 */
import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { users } from "../db/schema.js";

/**
 * The edition of the Terms + Privacy Policy shown at sign-up. Must match
 * LEGAL_EDITION in apps/web/lib/legal/document.ts. Bump it whenever the
 * documents change in substance (for example a new company or country in
 * Privacy sections 7 and 8).
 */
// 22 Oct 2026: "draft-2026-10-22" added Groq; "2026-10-22" is the first non-draft edition, which names the countries
// in Privacy section 8 and drops Document AI from section 7.
// 30 Oct 2026 (LEG1): "2026-10-30" adds the turn record, staff access, shared workspaces, pictures, the invite mail
// provider and who pays in a shared workspace.
export const CURRENT_LEGAL_VERSION = "2026-10-30";

/** Whether a stored record is for the current edition (a record for an older one asks again). */
export function isCurrentLegalVersion(version: string | null | undefined): boolean {
  return version === CURRENT_LEGAL_VERSION;
}

/**
 * Clerk reports `legal_accepted_at` as epoch milliseconds, or null when
 * the consent box is off. Anything unusable becomes null, so a bad value
 * never writes a bogus row.
 */
export function clerkLegalAcceptedAtToDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Record consent to the current edition on a users row that has none yet,
 * or, with `replaceOutdated` (our own consent step only), on one whose
 * record is for an older edition. Returns true when a timestamp was given
 * (the write is a no-op if a record it may not replace is stored). Match
 * by our id or by Clerk's id.
 */
export async function recordLegalConsent(
  db: Database,
  who: { userId: string } | { clerkUserId: string },
  acceptedAt: Date | null,
  opts: { replaceOutdated?: boolean } = {}
): Promise<boolean> {
  if (!acceptedAt) return false;
  const match = "userId" in who ? eq(users.id, who.userId) : eq(users.clerkUserId, who.clerkUserId);
  const replaceable = opts.replaceOutdated
    ? or(
        isNull(users.legalAcceptedAt),
        isNull(users.legalVersion),
        ne(users.legalVersion, CURRENT_LEGAL_VERSION)
      )
    : isNull(users.legalAcceptedAt);
  await db
    .update(users)
    .set({ legalAcceptedAt: acceptedAt, legalVersion: CURRENT_LEGAL_VERSION })
    .where(and(match, replaceable, isNull(users.deletedAt)));
  return true;
}
