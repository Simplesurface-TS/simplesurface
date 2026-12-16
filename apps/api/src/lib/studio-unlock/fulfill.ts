/**
 * Studio-unlock settlement (Sprint 4 / item A) — mirrors
 * `fulfillTopupByOrderId` (routes/webhooks/razorpay.ts) but grants a
 * permanent per-user ENTITLEMENT instead of credits: no credit_ledger
 * row, no grantCredits call. The single fact that means "this user has
 * unlocked Studio" is `studio_unlock_requests.status = 'paid'`.
 *
 * Shared by the RazorPay webhook and the synchronous
 * `/studio-unlock/confirm` checkout-confirm route, so — like its
 * top-up sibling — it MUST be safe under concurrent callers.
 *
 * Idempotency + race-safety: a single conditional UPDATE atomically
 * "claims" the `payments` row (created -> paid); only the one caller
 * whose UPDATE matches a still-'created' row proceeds. The buyer's
 * `studio_unlock_requests` row — found by `user_id` off the just-claimed
 * payments row, which the "at most one non-denied row per user" index
 * (migration 0093) makes unambiguous — flips 'approved' -> 'paid' in
 * the SAME transaction, so a mid-flight failure rolls the whole thing
 * back (never a paid-but-unentitled payment row).
 *
 * Requires a BYPASSRLS handle (adminDb): flipping another user's
 * studio_unlock_requests row and payments row is a privileged write
 * the runtime role cannot perform under RLS.
 */
import { and, eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { payments, studioUnlockRequests } from "../../db/schema.js";

export type StudioUnlockFulfillResult =
  | { status: "granted" }
  | { status: "granted_request_mismatch" } // money captured; see loud log below
  | { status: "already_settled" }
  | { status: "no_row" };

export async function fulfillStudioUnlockByOrderId(
  db: Database,
  args: { orderId: string; paymentId: string | null }
): Promise<StudioUnlockFulfillResult> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(payments)
      .set({ status: "paid", razorpayPaymentId: args.paymentId, updatedAt: new Date() })
      .where(and(eq(payments.razorpayOrderId, args.orderId), eq(payments.status, "created")))
      .returning({ id: payments.id, userId: payments.userId });

    if (claimed.length === 0) {
      const existing = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.razorpayOrderId, args.orderId))
        .limit(1);
      return { status: existing.length > 0 ? "already_settled" : "no_row" };
    }

    const row = claimed[0]!;

    // Normal flow: the buyer's request row is still 'approved' (order
    // creation requires 'approved' and never changes its status — only
    // this settlement does). A 0-match here means the row moved on some
    // other way between order-creation and payment (no code path does
    // that today); still worth a loud signal rather than a silent
    // no-op, since money was captured.
    const requestUpdate = await tx
      .update(studioUnlockRequests)
      .set({ status: "paid", paidAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(studioUnlockRequests.userId, row.userId),
          eq(studioUnlockRequests.status, "approved")
        )
      )
      .returning({ id: studioUnlockRequests.id });

    if (requestUpdate.length === 0) {
      return { status: "granted_request_mismatch" };
    }
    return { status: "granted" };
  });
}
