/**
 * RazorPay webhook — Phase 4 (top-ups).
 *
 * Signature-verified (HMAC-SHA256 over the raw body). On
 * `payment.captured` / `order.paid` it looks up our `payments` row by
 * order id and grants the SERVER-SET credit amount (from our row, never
 * the payload) via the privileged grant path, then flips the row to
 * 'paid'. Idempotent — RazorPay re-delivers webhooks; a row already
 * 'paid' is a no-op.
 *
 * Uses adminDb (BYPASSRLS): the webhook is unauthenticated (the
 * signature IS the auth) so there's no user session to scope RLS from,
 * and granting credits is a privileged write the runtime role can never
 * perform. This file is on the eslint adminDb allowlist for that reason.
 */
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { payments } from "../../db/schema.js";
import { activateOrgPool } from "../../lib/credits/org-billing.js";
import {
  cancelRazorpaySubscription,
  getRazorpayConfig,
  verifyWebhookSignature,
} from "../../lib/payments/razorpay.js";
import { grantCredits } from "../../lib/credits/provisioning.js";
import { alertFounder } from "../../lib/founder-alerts.js";
import { fulfillStudioUnlockByOrderId } from "../../lib/studio-unlock/fulfill.js";
import {
  activateSubscription,
  recordSubscriptionCharge,
  markSubscriptionStatus,
} from "../../lib/credits/subscription.js";

export interface RazorpayWebhookEvent {
  event: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        /** payment.failed only: RazorPay's reason, in its words and as a code. */
        error_description?: string;
        error_reason?: string;
      };
    };
    order?: { entity?: { id?: string } };
    subscription?: {
      entity?: {
        id?: string;
        status?: string;
        plan_id?: string;
        current_end?: number | null;
        notes?: Record<string, string>;
      };
    };
  };
}

export default async function razorpayWebhookRoutes(fastify: FastifyInstance) {
  // Encapsulated raw-body parser: the signature is HMAC over the EXACT
  // bytes RazorPay sent, so we must verify the raw body (not a
  // re-serialization). Registered inside this plugin, so it only
  // affects this route — every other JSON route keeps Fastify's default
  // object parser.
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    (_req as unknown as { rawBody?: string }).rawBody = body as string;
    try {
      done(null, (body as string).length ? JSON.parse(body as string) : {});
    } catch (err) {
      done(err as Error);
    }
  });

  fastify.post(
    "/webhooks/razorpay",
    {
      // RazorPay retries on non-2xx; the signature check is the real
      // access control, so don't let the rate limiter amplify retries.
      config: { rateLimit: false },
    },
    async (request, reply) => {
      const config = getRazorpayConfig();
      if (!config || !config.webhookSecret) {
        fastify.log.error("RAZORPAY_WEBHOOK_SECRET not set — rejecting webhook");
        return reply.status(503).send({ error: "webhook_not_configured" });
      }

      const signature = request.headers["x-razorpay-signature"];
      const rawBody = (request as unknown as { rawBody?: string }).rawBody ?? "";
      if (
        typeof signature !== "string" ||
        !verifyWebhookSignature(rawBody, signature, config.webhookSecret)
      ) {
        fastify.log.warn("razorpay webhook signature invalid");
        return reply.status(401).send({ error: "invalid_signature" });
      }

      try {
        await handleRazorpayEvent(fastify, request.body as RazorpayWebhookEvent);
      } catch (err) {
        fastify.log.error({ err }, "razorpay webhook handler failed");
        // 500 → RazorPay retries; transient DB errors recover.
        return reply.status(500).send({ error: "handler_failed" });
      }

      return reply.send({ ok: true });
    }
  );
}

/**
 * Dispatch a verified event. Extracted so unit tests can drive it
 * directly without the HMAC path. Delegates to the shared, race-safe
 * `fulfillTopupByOrderId` (used by BOTH the webhook and the synchronous
 * checkout-confirm endpoint).
 */
export async function handleRazorpayEvent(
  fastify: FastifyInstance,
  event: RazorpayWebhookEvent
): Promise<void> {
  // Subscription lifecycle (the retired monthly tiers: individual / pro /
  // promax, kept for existing subscribers). Distinct from the top-up path.
  if (event.event?.startsWith("subscription.")) {
    await handleSubscriptionEvent(fastify, event);
    return;
  }

  // A failed payment: nothing to grant; the founder is told (once per payment). RazorPay sends it only when the
  // webhook subscribes to payment.failed.
  if (event.event === "payment.failed") {
    const failed = event.payload?.payment?.entity;
    alertFounder("payment_failed", {
      orderId: failed?.order_id ?? null,
      paymentId: failed?.id ?? null,
      reason: failed?.error_description ?? failed?.error_reason ?? null,
    });
    fastify.log.info({ orderId: failed?.order_id ?? null }, "razorpay payment failed");
    return;
  }

  if (event.event !== "payment.captured" && event.event !== "order.paid") {
    fastify.log.info({ event: event.event }, "razorpay webhook ignored (unhandled event)");
    return;
  }

  const entity = event.payload?.payment?.entity;
  const orderId = entity?.order_id ?? event.payload?.order?.entity?.id;
  const paymentId = entity?.id ?? null;
  if (!orderId) {
    fastify.log.warn("razorpay webhook missing order_id");
    return;
  }

  // Both top-up and studio-unlock orders land on this same webhook; the
  // `payments.kind` set at order-creation time decides which fulfillment
  // path applies (studio-unlock grants an entitlement, not credits).
  const [row] = await fastify.adminDb
    .select({ kind: payments.kind })
    .from(payments)
    .where(eq(payments.razorpayOrderId, orderId))
    .limit(1);

  if (row?.kind === "studio_unlock") {
    const result = await fulfillStudioUnlockByOrderId(fastify.adminDb, { orderId, paymentId });
    if (result.status === "granted") alertFounder("payment", { orderId });
    if (result.status === "granted_request_mismatch") {
      fastify.log.error({ orderId }, "studio unlock captured but request row wasn't 'approved'");
    } else {
      fastify.log.info({ orderId, result: result.status }, "razorpay studio-unlock webhook");
    }
    return;
  }

  const result = await fulfillTopupByOrderId(fastify.adminDb, { orderId, paymentId });
  if (result.status === "granted") {
    fastify.log.info({ orderId, credits: result.credits }, "razorpay topup granted (webhook)");
  } else {
    fastify.log.info({ orderId, result: result.status }, "razorpay webhook: no grant");
  }
}

/**
 * Subscription lifecycle dispatch. RazorPay subscription events carry the
 * subscription entity (id / status / current_end / notes); `charged` also
 * carries the payment entity. We map back to the credit account by
 * subscription id (bound at create time), falling back to the accountId
 * we stamped in the subscription `notes`. All grants are idempotent.
 */
export async function handleSubscriptionEvent(
  fastify: FastifyInstance,
  event: RazorpayWebhookEvent
): Promise<void> {
  const sub = event.payload?.subscription?.entity;
  const subscriptionId = sub?.id;
  if (!subscriptionId) {
    fastify.log.warn(
      { event: event.event },
      "razorpay subscription webhook missing subscription id"
    );
    return;
  }
  const fallbackAccountId = sub?.notes?.accountId ?? null;
  const currentPeriodEnd = sub?.current_end ?? null;
  const razorpayPlanId = sub?.plan_id ?? null;
  const db = fastify.adminDb;

  switch (event.event) {
    case "subscription.activated":
    case "subscription.authenticated": {
      const r = await activateSubscription(db, {
        subscriptionId,
        status: sub?.status ?? "active",
        razorpayPlanId,
        currentPeriodEnd,
        fallbackAccountId,
      });
      if (r.refusedRetiredPlan) {
        await cancelRetiredPlanSubscription(fastify, subscriptionId);
        fastify.log.warn(
          { event: "retired_plan_link_refused", subscriptionId },
          "razorpay subscription activate: retired plan link refused and cancelled"
        );
      } else if (r.erased) {
        // #22 — an erased user has no billing life; the plan/status flip
        // was skipped. Distinct log line so this is countable apart from
        // "no account resolved at all".
        fastify.log.info(
          { subscriptionId },
          "razorpay subscription activate: account erased, skipped"
        );
      } else {
        fastify.log.info(
          { subscriptionId, updated: r.updated, tier: r.tier },
          "razorpay subscription activated"
        );
      }
      return;
    }
    case "subscription.charged": {
      const payment = event.payload?.payment?.entity;
      const paymentId = payment?.id;
      if (!paymentId) {
        fastify.log.warn({ subscriptionId }, "subscription.charged missing payment id");
        return;
      }
      const r = await recordSubscriptionCharge(db, {
        subscriptionId,
        paymentId,
        amountMinor: typeof payment?.amount === "number" ? payment.amount : 0,
        currency: payment?.currency ?? "INR",
        razorpayPlanId,
        currentPeriodEnd,
        fallbackAccountId,
      });
      if (r.status === "unknown_tier") {
        // Loud: a paid charge we could not map to a tier grants NOTHING.
        // Plans are retired: the six known plan ids live in LEGACY_RAZORPAY_PLAN_TIERS
        // (lib/credits/tier-registry.ts). An id not there needs adding and
        // a RazorPay re-delivery (500 below triggers its retry).
        fastify.log.error(
          { subscriptionId, razorpayPlanId },
          "subscription.charged: unknown tier — no bundle granted"
        );
        throw new Error(`subscription_charge_unknown_tier:${subscriptionId}`);
      }
      if (r.status === "granted_as_balance") {
        await cancelRetiredPlanSubscription(fastify, subscriptionId);
        fastify.log.warn(
          { event: "retired_plan_payment_kept_as_balance", subscriptionId, credits: r.credits },
          "razorpay subscription charged on a retired plan link: kept as balance, cancelled"
        );
        return;
      }
      fastify.log.info({ subscriptionId, result: r.status }, "razorpay subscription charged");
      return;
    }
    case "subscription.halted":
    case "subscription.cancelled":
    case "subscription.completed":
    case "subscription.pending": {
      const r = await markSubscriptionStatus(db, {
        subscriptionId,
        status: sub?.status ?? event.event.replace("subscription.", ""),
        currentPeriodEnd,
        fallbackAccountId,
      });
      fastify.log.info(
        { subscriptionId, event: event.event, updated: r.updated },
        "razorpay subscription status updated"
      );
      return;
    }
    default:
      fastify.log.info({ event: event.event }, "razorpay subscription webhook ignored");
  }
}

/**
 * Review M1: cancel a retired-plan subscription in RazorPay straight away
 * (not at cycle end), so a never-paid link can't charge again. Errors are
 * logged, never thrown: our own records already refuse the plan, and a
 * thrown error would make RazorPay re-deliver the event.
 */
async function cancelRetiredPlanSubscription(
  fastify: FastifyInstance,
  subscriptionId: string
): Promise<void> {
  const config = getRazorpayConfig();
  if (!config) return;
  try {
    await cancelRazorpaySubscription(config, { subscriptionId, cancelAtCycleEnd: false });
  } catch (err) {
    fastify.log.error(
      { err, subscriptionId },
      "retired plan subscription: RazorPay cancel failed; cancel it in the dashboard"
    );
  }
}

export type FulfillResult =
  | { status: "granted"; credits: number; balanceAfter: number }
  | { status: "already_settled" }
  | { status: "no_row" };

/**
 * Settle a top-up by RazorPay order id: grant the SERVER-SET credits
 * (from our `payments` row, never the caller's payload) and flip the
 * row to 'paid'. Shared by the webhook and the checkout-confirm route,
 * so it MUST be safe under concurrent callers.
 *
 * Idempotency + race-safety: a single conditional UPDATE atomically
 * "claims" the row (created → paid) and RETURNs it. Only the one caller
 * whose UPDATE matches a still-'created' row proceeds to grant; a
 * concurrent second caller (or a RazorPay webhook re-delivery) matches
 * zero rows and no-ops. The claim + grant + ledger-id write run in ONE
 * transaction, so a mid-flight failure rolls the claim back (the
 * backstop caller can then re-claim) — never a paid-but-ungranted row.
 *
 * Requires a BYPASSRLS handle (adminDb): granting 'topup' credits is a
 * privileged write the runtime role cannot perform under RLS.
 */
export async function fulfillTopupByOrderId(
  db: Database,
  args: { orderId: string; paymentId: string | null }
): Promise<FulfillResult> {
  const result = await fulfillTopupInTx(db, args);
  // Founder alerts: after the commit, once per order whichever caller (webhook or checkout confirm) granted it.
  if (result.status === "granted") alertFounder("payment", { orderId: args.orderId });
  return result;
}

function fulfillTopupInTx(
  db: Database,
  args: { orderId: string; paymentId: string | null }
): Promise<FulfillResult> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(payments)
      .set({ status: "paid", razorpayPaymentId: args.paymentId, updatedAt: new Date() })
      .where(and(eq(payments.razorpayOrderId, args.orderId), eq(payments.status, "created")))
      .returning({
        id: payments.id,
        accountId: payments.accountId,
        credits: payments.credits,
        pack: payments.pack,
      });

    if (claimed.length === 0) {
      const existing = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.razorpayOrderId, args.orderId))
        .limit(1);
      return { status: existing.length > 0 ? "already_settled" : "no_row" };
    }

    const row = claimed[0]!;
    // `tx` is a PgTransaction; grantCredits takes the `Database` handle.
    // Mirror the withRLS convention (db/with-rls.ts) of casting the tx —
    // the operations grantCredits performs are valid on a transaction.
    const { ledgerId, balanceAfter } = await grantCredits(tx as unknown as Database, {
      accountId: row.accountId,
      credits: row.credits,
      kind: "topup",
      description: `Top-up: ${row.pack ?? "pack"} (${row.credits} credits)`,
      metadata: { razorpayOrderId: args.orderId, razorpayPaymentId: args.paymentId },
    });
    await tx.update(payments).set({ ledgerId }).where(eq(payments.id, row.id));
    // A company's first settled top-up turns its pending account into the shared pool (launch A-N5, review S4):
    // only now do the company's members start drawing from it.
    await activateOrgPool(tx as unknown as Database, row.accountId);

    return { status: "granted", credits: row.credits, balanceAfter };
  });
}
