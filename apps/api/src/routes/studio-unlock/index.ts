/**
 * Studio unlock routes (Sprint 4 / item A) — user-facing half of the
 * manual-approval + $24 unlock flow. Mirrors the shape of
 * routes/payments/index.ts (order/confirm) with an extra request/status
 * step in front for the CEO's manual approval gate.
 *
 *   GET  /studio-unlock/status   — the caller's current gate state
 *   POST /studio-unlock/request  — file a request (idempotent: 409 if
 *                                   one is already pending/approved/paid)
 *   POST /studio-unlock/order    — mint the $24 RazorPay order (only
 *                                   once the request is 'approved')
 *   POST /studio-unlock/confirm  — verify checkout signature + settle
 *                                   (the webhook is the authoritative
 *                                   backstop, same as topup/confirm)
 *
 * Entitlement itself is never granted here from anything the client
 * sends — `fulfillStudioUnlockByOrderId` flips it, driven only by a
 * RazorPay-signed payment.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withRLS } from "../../db/with-rls.js";
import { creditAccounts, payments, studioUnlockRequests } from "../../db/schema.js";
import { getStudioEntitlementStatus } from "../../lib/studio-unlock/entitlement.js";
import { fulfillStudioUnlockByOrderId } from "../../lib/studio-unlock/fulfill.js";
import {
  createRazorpayOrder,
  getRazorpayConfig,
  STUDIO_UNLOCK_PRICE_MINOR,
  verifyCheckoutSignature,
  type Currency,
} from "../../lib/payments/razorpay.js";

function rlsCtx(request: FastifyRequest): { userId: string; orgId: string | null } {
  return { userId: request.authUser!.id, orgId: request.authUser!.activeOrgId ?? null };
}

const orderBodySchema = z
  .object({
    currency: z.enum(["USD", "INR"]).default("USD"),
  })
  .strict();

const confirmBodySchema = z
  .object({
    razorpay_order_id: z.string().min(1),
    razorpay_payment_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
  })
  .strict();

const REQUEST_LIVE_STATUSES = new Set(["pending", "approved", "paid"]);

export default async function studioUnlockRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/studio-unlock/status", async (request, reply) => {
    const status = await getStudioEntitlementStatus(fastify, request);
    return reply.send(status);
  });

  fastify.post("/studio-unlock/request", async (request, reply) => {
    const userId = request.authUser!.id;
    const status = await getStudioEntitlementStatus(fastify, request);
    if (REQUEST_LIVE_STATUSES.has(status.requestStatus)) {
      return reply
        .status(409)
        .send({ error: "request_exists", requestStatus: status.requestStatus });
    }

    await withRLS(fastify.db, rlsCtx(request), (db) =>
      db.insert(studioUnlockRequests).values({ userId })
    );
    return reply.status(201).send({ requestStatus: "pending" });
  });

  fastify.post("/studio-unlock/order", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });

    const parsedBody = orderBodySchema.safeParse(request.body ?? {});
    if (!parsedBody.success) {
      return reply
        .status(400)
        .send({ error: "invalid_request", details: parsedBody.error.flatten() });
    }
    const currency: Currency = parsedBody.data.currency;
    const amountMinor = STUDIO_UNLOCK_PRICE_MINOR[currency];

    const userId = request.authUser!.id;
    const status = await getStudioEntitlementStatus(fastify, request);
    if (status.requestStatus === "paid") {
      return reply.status(409).send({ error: "already_unlocked" });
    }
    if (status.requestStatus !== "approved") {
      return reply.status(403).send({ error: "not_approved", requestStatus: status.requestStatus });
    }

    // Resolve the buyer's personal credit account — `payments.account_id`
    // is NOT NULL for every kind (studio_unlock grants no credits, but
    // still records the charge against the account for audit symmetry
    // with the topup rows).
    const account = await withRLS(fastify.db, rlsCtx(request), async (tx) => {
      const [row] = await tx
        .select({ id: creditAccounts.id })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
        .limit(1);
      return row ?? null;
    });
    if (!account) return reply.status(409).send({ error: "no_credit_account" });

    let order;
    try {
      order = await createRazorpayOrder(config, {
        amountMinor,
        currency,
        receipt: `studio_unlock_${userId}_${Date.now()}`,
        notes: { userId, kind: "studio_unlock" },
      });
    } catch (err) {
      request.log.error({ err }, "razorpay studio-unlock order creation failed");
      return reply.status(502).send({ error: "razorpay_order_failed" });
    }

    await withRLS(fastify.db, rlsCtx(request), (tx) =>
      tx.insert(payments).values({
        userId,
        accountId: account.id,
        kind: "studio_unlock",
        pack: null,
        credits: 0,
        amountMinor,
        currency,
        status: "created",
        razorpayOrderId: order.id,
      })
    );

    return reply.send({
      orderId: order.id,
      keyId: config.keyId,
      amountMinor,
      currency,
    });
  });

  fastify.post("/studio-unlock/confirm", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });

    const parsed = confirmBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    }
    const {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = parsed.data;

    if (!verifyCheckoutSignature(orderId, paymentId, signature, config.keySecret)) {
      return reply.status(400).send({ error: "invalid_signature" });
    }

    const userId = request.authUser!.id;
    const owned = await withRLS(fastify.db, rlsCtx(request), async (tx) => {
      const [row] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.razorpayOrderId, orderId),
            eq(payments.userId, userId),
            eq(payments.kind, "studio_unlock")
          )
        )
        .limit(1);
      return row ?? null;
    });
    if (!owned) return reply.status(404).send({ error: "order_not_found" });

    const result = await fulfillStudioUnlockByOrderId(fastify.adminDb, { orderId, paymentId });
    if (result.status === "granted_request_mismatch") {
      // Money captured, entitlement flip didn't land — needs manual
      // reconciliation (flip the row via admin), not a code retry.
      request.log.error(
        { orderId, userId },
        "studio unlock payment captured but the request row wasn't 'approved' at settlement"
      );
    }

    return reply.send({
      status: result.status,
      entitled: result.status === "granted" || result.status === "already_settled",
    });
  });
}
