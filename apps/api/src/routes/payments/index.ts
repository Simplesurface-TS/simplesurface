/**
 * Payments routes — pay as you go top-ups.
 *
 * POST /payments/topup/order — authenticated. Mints a RazorPay order
 * for a top-up pack and records a `payments` row (status='created').
 * Returns the order id + publishable key id so the client can open
 * RazorPay checkout. The webhook (/webhooks/razorpay) settles it.
 *
 * The buyer's account INSERT runs under withRLS (runtime role) — the
 * payments RLS policy keys on user_id = app_current_user_id(). 503 when
 * RazorPay keys aren't configured yet, so this is safe to deploy ahead
 * of the live account.
 *
 * Monthly plans are retired (decision 7 Oct 2026): subscribe and
 * change-tier answer 410 `plans_retired`; cancel stays for a
 * subscription that already exists.
 *
 * Company balance (launch A-N5): `scope: "org"` on the order buys for the
 * caller's company pool instead of their personal balance. Only an admin
 * of a real (non-personal) company org may, checked on the verified JWT's
 * org and role. "Set up your company's balance" is simply Add funds for the
 * company. The pool only comes into use when a payment settles (review
 * S4): the order points at a PENDING org account (plan 'org_pending',
 * invisible to every gate and to Billing), and `fulfillTopupByOrderId`
 * turns it into the 'org' pool when the money arrives. An abandoned
 * checkout changes nothing for the company's members.
 *
 * Currency (Joshua, 23 Oct: dollars everywhere): every price is in US dollars. The rupee price and the RazorPay INR
 * path are only for a payer whose billing is Indian. The code holds no billing or card country (no country column on
 * the account, the profile or the org, and checkout keeps none), so the one signal it has is used: the payer has
 * already paid in rupees here (a `payments` row of theirs with currency INR, status paid). `payerCurrency` decides it
 * on the server, for the packs the dialog shows and for the order itself; a client cannot pick INR.
 *
 * A first-time payer with an Indian-issued card (final-fixes R2 should-fix 4): an Indian card often cannot authorise
 * dollars, so a declined USD payment is checked on the server (POST /payments/topup/declined). RazorPay's payment entity
 * says whether the card was international or domestic (`international`); on this Indian merchant account, a failed USD
 * card payment with `international: false` on the caller's own order means an Indian card, and INR is offered. The
 * order route then takes that declined payment id (`declinedPaymentId`) and checks it again before it prices the order
 * in rupees. Nothing is stored: once the rupee payment settles, `payerCurrency` makes them INR from then on.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withRLS } from "../../db/with-rls.js";
import { creditAccounts, payments } from "../../db/schema.js";
import {
  loadCompanyOrg,
  loadRealCompany,
  ORG_POOL_PENDING_PLAN,
} from "../../lib/credits/org-billing.js";
import { readBalanceUsd } from "../../lib/credits/balance-usd.js";
import { getBillingPolicy } from "../../lib/credits/metered-usage.js";
import { moneyLines } from "../../moe-content/money.js";
import {
  cancelRazorpaySubscription,
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayConfig,
  RAZORPAY_PAYMENT_ID,
  type RazorpayConfig,
  TOPUP_PRICING,
  verifyCheckoutSignature,
  type Currency,
} from "../../lib/payments/razorpay.js";
import { fulfillTopupByOrderId } from "../webhooks/razorpay.js";

/** Stable error code for the retired subscription routes (410). */
export const PLANS_RETIRED_ERROR = "plans_retired";

const orderBodySchema = z
  .object({
    pack: z.enum(["small", "medium", "large"]),
    /** Ignored (older clients still send it): the server decides the currency (`payerCurrency`). */
    currency: z.enum(["INR", "USD"]).optional(),
    /** Whose balance the funds go to: the caller's own (default) or their company's shared pool (admins only). */
    scope: z.enum(["user", "org"]).default("user"),
    /** A USD payment of theirs declined on an Indian card (POST /payments/topup/declined): the order is in rupees. */
    declinedPaymentId: z.string().regex(RAZORPAY_PAYMENT_ID).optional(),
  })
  .strict();

const declinedBodySchema = z
  .object({ razorpay_payment_id: z.string().regex(RAZORPAY_PAYMENT_ID) })
  .strict();

const confirmBodySchema = z
  .object({
    razorpay_order_id: z.string().min(1),
    razorpay_payment_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
  })
  .strict();

/**
 * The currency this payer pays in: INR only when their billing is Indian, which the code knows from one fact, a top-up
 * they already paid in rupees here; USD otherwise (see the header). Read under the payer's own RLS.
 */
async function payerCurrency(fastify: FastifyInstance, userId: string): Promise<Currency> {
  const [row] = await withRLS(fastify.db, { userId, orgId: null }, (tx) =>
    tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(eq(payments.userId, userId), eq(payments.currency, "INR"), eq(payments.status, "paid"))
      )
      .limit(1)
  );
  return row ? "INR" : "USD";
}

/**
 * Whether a declined USD payment offers INR: "inr" when RazorPay's payment is a failed USD card payment on a domestic
 * (Indian-issued) card, on a top-up order of the caller's own; "not_found" when the order is not theirs; else
 * "not_offered". The order comes from RazorPay's own payment entity, never the client. Throws when RazorPay can't be
 * read.
 */
async function inrAfterDecline(
  fastify: FastifyInstance,
  config: RazorpayConfig,
  userId: string,
  paymentId: string
): Promise<"inr" | "not_offered" | "not_found"> {
  const payment = await fetchRazorpayPayment(config, paymentId);
  const orderId = typeof payment.order_id === "string" ? payment.order_id : null;
  if (!orderId) return "not_found";
  const [own] = await withRLS(fastify.db, { userId, orgId: null }, (tx) =>
    tx
      .select({ currency: payments.currency })
      .from(payments)
      .where(
        and(
          eq(payments.razorpayOrderId, orderId),
          eq(payments.userId, userId),
          eq(payments.kind, "topup")
        )
      )
      .limit(1)
  );
  if (!own) return "not_found";
  const indianCardDecline =
    own.currency === "USD" &&
    payment.status === "failed" &&
    payment.currency === "USD" &&
    payment.method === "card" &&
    payment.international === false;
  return indianCardDecline ? "inr" : "not_offered";
}

export default async function paymentsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /payments/topup/packs — the published top-up catalog (credits +
   * per-currency price) so the checkout UI renders options without
   * hardcoding prices client-side. Display only; the charged amount is
   * server-set at order time. No sensitive data. `currency` is the one the order will use. Money M3: the dialog
   * shows dollars only (what each pack adds); a rupee payer reads one line (`lines.inr_checkout`, copy:money.LINES)
   * and sees the rupee amount only in RazorPay's own checkout.
   */
  fastify.get("/payments/topup/packs", async (request, reply) => {
    const currency = await payerCurrency(fastify, request.authUser!.id);
    return reply.send({ packs: TOPUP_PRICING, currency, lines: moneyLines() });
  });

  fastify.post("/payments/topup/order", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });

    const parsed = orderBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const { pack, scope, declinedPaymentId } = parsed.data;
    const userId = request.authUser!.id;
    let currency = await payerCurrency(fastify, userId);
    if (declinedPaymentId && currency === "USD") {
      let offered: Awaited<ReturnType<typeof inrAfterDecline>>;
      try {
        offered = await inrAfterDecline(fastify, config, userId, declinedPaymentId);
      } catch (err) {
        request.log.error({ err }, "razorpay payment fetch failed");
        return reply.status(502).send({ error: "razorpay_payment_fetch_failed" });
      }
      if (offered === "not_found") return reply.status(404).send({ error: "order_not_found" });
      if (offered === "not_offered") return reply.status(409).send({ error: "inr_not_offered" });
      currency = "INR";
    }
    const pricing = TOPUP_PRICING[pack];
    const amountMinor = pricing.amountMinor[currency];

    let account: { id: string } | null;
    if (scope === "org") {
      // The company's shared pool: only an admin of a real company org (verified JWT org + role, never the body).
      const orgId = request.authUser!.activeOrgId ?? null;
      const company = await loadCompanyOrg(fastify.adminDb, orgId);
      if (!company) return reply.status(404).send({ error: "no_organization" });
      if (request.authUser!.activeOrgRole !== "admin")
        return reply.status(403).send({ error: "admin_required" });
      // A shared balance is MADE only for a real company (two or more people, org-billing.ts `loadRealCompany`): a
      // solo analyst in a non-personal org was being given a second, "company" balance (staging, 11 Nov). An org
      // whose pool already exists can always add funds to it, so a firm is never locked out of its own balance.
      if (
        !(await hasActiveOrgPool(fastify, company.id)) &&
        !(await loadRealCompany(fastify.adminDb, company.id, userId))
      )
        return reply.status(404).send({ error: "no_organization" });
      account = await ensureCompanyAccount(fastify, company.id);
    } else {
      // Resolve the buyer's personal credit account (must already exist —
      // provisioned at signup / by the daily sweep).
      account = await withRLS(fastify.db, { userId, orgId: null }, async (tx) => {
        const [row] = await tx
          .select({ id: creditAccounts.id })
          .from(creditAccounts)
          .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
          .limit(1);
        return row ?? null;
      });
    }
    if (!account) return reply.status(409).send({ error: "no_credit_account" });

    let order;
    try {
      order = await createRazorpayOrder(config, {
        amountMinor,
        currency,
        receipt: `topup_${pack}_${Date.now()}`,
        notes: { userId, pack, scope },
      });
    } catch (err) {
      request.log.error({ err }, "razorpay order creation failed");
      return reply.status(502).send({ error: "razorpay_order_failed" });
    }

    await withRLS(fastify.db, { userId, orgId: null }, (tx) =>
      tx.insert(payments).values({
        userId,
        accountId: account.id,
        kind: "topup",
        pack,
        credits: pricing.credits,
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
      credits: pricing.credits,
      pack,
    });
  });

  /**
   * POST /payments/topup/confirm — Standard-Checkout success handler.
   *
   * The browser posts the three values RazorPay returns on a successful
   * payment. We verify the checkout signature (HMAC over
   * `order_id|payment_id` with our KEY SECRET — proves RazorPay produced
   * it for this order/payment), confirm the order belongs to the caller
   * (RLS-scoped read), then settle it via the SHARED idempotent
   * `fulfillTopupByOrderId` (same path the webhook uses; the credited
   * amount comes from our server-set `payments` row, never the client).
   *
   * This gives instant in-app confirmation; the webhook remains the
   * authoritative backstop for the browser-closed-before-callback case.
   * Both routes are idempotent, so a double-settle is impossible.
   */
  fastify.post("/payments/topup/confirm", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });

    const parsed = confirmBodySchema.safeParse(request.body ?? {});
    if (!parsed.success)
      return reply.status(400).send({ error: "invalid_request", details: parsed.error.flatten() });

    const {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = parsed.data;

    if (!verifyCheckoutSignature(orderId, paymentId, signature, config.keySecret)) {
      return reply.status(400).send({ error: "invalid_signature" });
    }

    const userId = request.authUser!.id;

    // Ownership: the buyer may only confirm their OWN order. RLS scopes
    // the read to the caller, so a foreign order id resolves to nothing.
    const owned = await withRLS(fastify.db, { userId, orgId: null }, async (tx) => {
      const [row] = await tx
        .select({ id: payments.id, accountId: payments.accountId })
        .from(payments)
        .where(and(eq(payments.razorpayOrderId, orderId), eq(payments.userId, userId)))
        .limit(1);
      return row ?? null;
    });
    if (!owned) return reply.status(404).send({ error: "order_not_found" });

    const result = await fulfillTopupByOrderId(fastify.adminDb, { orderId, paymentId });

    // The balance the order paid into: the buyer's own, or their company's pool for a company order. The order is
    // the caller's own (checked above), so reading its account by id is scoped by that ownership.
    const [paid] = await fastify.adminDb
      .select({ b: creditAccounts.balanceCredits })
      .from(creditAccounts)
      .where(eq(creditAccounts.id, owned.accountId))
      .limit(1);
    const balance = paid?.b ?? null;
    // Money M2: the new balance in dollars, net of what the ledger carries, as every other screen shows it.
    const { creditValueUsd } = await getBillingPolicy(fastify.adminDb);
    const balanceUsd =
      (await readBalanceUsd(fastify.adminDb, owned.accountId, creditValueUsd))?.balanceUsd ?? null;

    return reply.send({
      status: result.status,
      creditsAdded: result.status === "granted" ? result.credits : 0,
      balance,
      balanceUsd,
    });
  });

  /**
   * POST /payments/topup/declined — a USD payment the checkout reported as failed. Answers `{ inr: true }` when it was
   * declined on an Indian-issued card (see the header), so the dialog offers the rupee packs; `{ inr: false }`
   * otherwise. 404 when the payment's order is not the caller's own.
   */
  fastify.post("/payments/topup/declined", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });
    const parsed = declinedBodySchema.safeParse(request.body ?? {});
    if (!parsed.success)
      return reply.status(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    let offered: Awaited<ReturnType<typeof inrAfterDecline>>;
    try {
      offered = await inrAfterDecline(
        fastify,
        config,
        request.authUser!.id,
        parsed.data.razorpay_payment_id
      );
    } catch (err) {
      request.log.error({ err }, "razorpay payment fetch failed");
      return reply.status(502).send({ error: "razorpay_payment_fetch_failed" });
    }
    if (offered === "not_found") return reply.status(404).send({ error: "order_not_found" });
    return reply.send({ inr: offered === "inr" });
  });

  /**
   * Monthly plans are RETIRED (pay as you go only, decision 7 Oct 2026,
   * launch blocker 1). No new subscription can be started, resumed or
   * switched:
   *   GET  /payments/subscription               → { configured: false, retired: true }
   *   POST /payments/subscribe                  → 410 plans_retired
   *   POST /payments/subscription/change-tier   → 410 plans_retired
   * The routes stay registered (not 404) so an old client gets a clear,
   * stable answer. The safe path for a subscription that already exists
   * is kept: POST /payments/subscription/cancel below, the subscription
   * webhook (a paid cycle is still fulfilled) and the lapse reaper.
   */
  fastify.get("/payments/subscription", async (_request, reply) => {
    return reply.send({ configured: false, retired: true });
  });

  const plansRetired = async (_request: unknown, reply: FastifyReply) =>
    reply.status(410).send({ error: PLANS_RETIRED_ERROR });
  fastify.post("/payments/subscribe", plansRetired);
  fastify.post("/payments/subscription/change-tier", plansRetired);

  /**
   * POST /payments/subscription/cancel — cancel the caller's ACTIVE
   * subscription. Always `cancel_at_cycle_end` — the account keeps its
   * tier's access through the already-paid period (same "no bonus days,
   * no early clawback" posture as the lapse-downgrade reaper). RazorPay
   * reports `subscription.cancelled`; `markSubscriptionStatus` records it
   * immediately, and the daily lapse-downgrade reaper
   * (downgradeLapsedSubscriptions) converts the account to pay as you go, keeping its unused budget as balance, once the
   * period actually ends.
   */
  fastify.post("/payments/subscription/cancel", async (request, reply) => {
    const config = getRazorpayConfig();
    if (!config) return reply.status(503).send({ error: "payments_not_configured" });

    const userId = request.authUser!.id;
    const account = await withRLS(fastify.db, { userId, orgId: null }, async (tx) => {
      const [row] = await tx
        .select({
          id: creditAccounts.id,
          status: creditAccounts.subscriptionStatus,
          subscriptionId: creditAccounts.razorpaySubscriptionId,
        })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
        .limit(1);
      return row ?? null;
    });
    if (!account) return reply.status(409).send({ error: "no_credit_account" });
    if (
      !account.subscriptionId ||
      (account.status !== "active" && account.status !== "authenticated")
    ) {
      return reply.status(409).send({ error: "no_active_subscription" });
    }

    let cancelled;
    try {
      cancelled = await cancelRazorpaySubscription(config, {
        subscriptionId: account.subscriptionId,
        cancelAtCycleEnd: true,
      });
    } catch (err) {
      request.log.error({ err }, "razorpay subscription cancel failed");
      return reply.status(502).send({ error: "razorpay_subscription_cancel_failed" });
    }

    return reply.send({ subscriptionId: cancelled.id, status: cancelled.status });
  });
}

/** Whether the org already has its shared pool (plan 'org'): the account its members' work is paid from. */
async function hasActiveOrgPool(fastify: FastifyInstance, orgId: string): Promise<boolean> {
  const [row] = await fastify.adminDb
    .select({ id: creditAccounts.id })
    .from(creditAccounts)
    .where(
      and(
        eq(creditAccounts.ownerType, "org"),
        eq(creditAccounts.ownerId, orgId),
        eq(creditAccounts.plan, "org")
      )
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The account a company order pays into: the existing 'org' pool, or else a PENDING one (plan 'org_pending', no
 * balance), made here if the org has neither. A pending account is not the pool until a payment settles into it
 * (review S4). Idempotent on the per-owner unique index; a racing create is re-read.
 *
 * Null when the org already has an account on another plan (an old org trial): only a plan-'org' account is the pool
 * runs draw from (`resolveBillingAccountId`), so money paid into it would never show. Firm accounts are not converted
 * here; that stays an admin-console decision.
 */
async function ensureCompanyAccount(
  fastify: FastifyInstance,
  orgId: string
): Promise<{ id: string } | null> {
  const read = () =>
    fastify.adminDb
      .select({ id: creditAccounts.id, plan: creditAccounts.plan })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, orgId)))
      .limit(1);
  let [row] = await read();
  if (!row) {
    await fastify.adminDb
      .insert(creditAccounts)
      .values({
        ownerType: "org",
        ownerId: orgId,
        plan: ORG_POOL_PENDING_PLAN,
        balanceCredits: 0,
        bundleBalanceCredits: 0,
        topupBalanceCredits: 0,
        monthlyGrant: 0,
      })
      .onConflictDoNothing();
    [row] = await read();
  }
  if (!row) return null;
  if (row.plan !== "org" && row.plan !== ORG_POOL_PENDING_PLAN) {
    fastify.log.warn(
      { orgId, plan: row.plan },
      "company top-up refused: org account is not a pool"
    );
    return null;
  }
  return { id: row.id };
}
