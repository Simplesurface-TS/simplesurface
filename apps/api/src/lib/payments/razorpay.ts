/**
 * RazorPay integration — Phase 4 (top-ups).
 *
 * REST + node crypto only (no SDK dependency, no SDK version risk).
 * Everything is config-gated on the three secrets below, so the routes
 * deploy safely and return `payments_not_configured` until the live
 * account + keys exist (the founder supplies these via Secret Manager;
 * Claude never creates the account or handles live credentials).
 *
 * Secrets (Secret Manager → Cloud Run env):
 *   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
 */
import crypto from "node:crypto";
import type { Currency } from "../credits/tier-registry.js";

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  /**
   * Only set once a dashboard webhook exists. The order + checkout-
   * confirm paths DON'T need it (they auth via key secret); the webhook
   * route alone requires it. Nullable so top-ups work end-to-end with
   * just KEY_ID + KEY_SECRET before the webhook is wired.
   */
  webhookSecret: string | null;
}

/**
 * Core RazorPay creds. Returns null only when KEY_ID / KEY_SECRET are
 * unset — the order + confirm routes 503 in that case. `webhookSecret`
 * is carried through but may be null; the webhook route checks it
 * separately (503s when absent) so it can deploy ahead of the dashboard
 * webhook config.
 */
export function getRazorpayConfig(): RazorpayConfig | null {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret, webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? null };
}

/** Re-exported for existing importers (the order route, the studio unlock). */
export type { Currency } from "../credits/tier-registry.js";

export interface TopupPackPricing {
  credits: number;
  /** Charge amount in the currency's MINOR unit (paise / cents). */
  amountMinor: Record<Currency, number>;
}

/**
 * Top-up packs — credits + charge price. Credits mirror burn-table
 * TOPUP_PACKS at the flat 10¢/credit value (LOCKED 2026-07-03: no
 * volume-discount games). USD is the canonical price; the INR charge
 * amounts are display/charge equivalents for RazorPay's INR rail
 * (₹90/$ rounding — adjust here if FX drifts materially; this is a
 * checkout price, not a metering peg).
 */
export const TOPUP_PRICING: Record<string, TopupPackPricing> = {
  small: { credits: 100, amountMinor: { INR: 90000, USD: 1000 } }, // ₹900 / $10
  medium: { credits: 250, amountMinor: { INR: 225000, USD: 2500 } }, // ₹2,250 / $25
  large: { credits: 500, amountMinor: { INR: 450000, USD: 5000 } }, // ₹4,500 / $50
};

/**
 * Studio unlock — a single one-time charge (Sprint 4 / item A; INR added
 * alongside the m7 currency switch). Grants no credits — it's a permanent
 * entitlement flip on `studio_unlock_requests`, not a credit purchase.
 * No GST anywhere in this app (CEO ruling, 2026-07-19: below the
 * registration threshold) — these are flat charge amounts, not
 * exclusive-of-tax list prices.
 */
export const STUDIO_UNLOCK_PRICE_MINOR: Record<Currency, number> = {
  USD: 2400, // $24.00
  INR: 210000, // ₹2,100.00
};

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  status: string;
  receipt?: string;
}

/**
 * Create a RazorPay order. `fetchImpl` is injectable for tests; defaults
 * to global fetch. Throws on a non-2xx response.
 */
export async function createRazorpayOrder(
  config: RazorpayConfig,
  args: {
    amountMinor: number;
    currency: Currency;
    receipt: string;
    notes?: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch
): Promise<RazorpayOrder> {
  const auth = Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64");
  const res = await fetchImpl("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: args.amountMinor,
      currency: args.currency,
      receipt: args.receipt,
      notes: args.notes ?? {},
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`razorpay_order_failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return (await res.json()) as RazorpayOrder;
}

/**
 * The payment fields the decline check reads (GET /v1/payments/:id). `international` is RazorPay's "whether the payment
 * is done via an international card or a domestic one": on this Indian merchant account, false is an Indian-issued
 * card.
 */
export interface RazorpayPayment {
  id: string;
  order_id?: string | null;
  status?: string;
  currency?: string;
  method?: string;
  international?: unknown;
}

/** A RazorPay payment id ("pay_" and letters/digits): checked before it goes into a URL path. */
export const RAZORPAY_PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;

/** Fetch one payment by id. `fetchImpl` is injectable for tests. Throws on a bad id or a non-2xx response. */
export async function fetchRazorpayPayment(
  config: RazorpayConfig,
  paymentId: string,
  fetchImpl: typeof fetch = fetch
): Promise<RazorpayPayment> {
  if (!RAZORPAY_PAYMENT_ID.test(paymentId)) throw new Error("razorpay_payment_id_invalid");
  const auth = Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64");
  const res = await fetchImpl(`https://api.razorpay.com/v1/payments/${paymentId}`, {
    method: "GET",
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`razorpay_payment_fetch_failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return (await res.json()) as RazorpayPayment;
}

export interface RazorpaySubscription {
  id: string;
  entity: string;
  plan_id: string;
  status: string;
  short_url: string | null;
  current_end: number | null;
  notes?: Record<string, string>;
}

/**
 * Cancel a subscription. `cancelAtCycleEnd: true` (the only mode this
 * app uses) keeps the mandate — and the account's access — alive through
 * the already-paid period; RazorPay reports `subscription.cancelled` and
 * `markSubscriptionStatus` records it, then the lapse-downgrade reaper
 * (subscription.ts downgradeLapsedSubscriptions) reverts the account once
 * that period actually ends. Throws on non-2xx.
 */
export async function cancelRazorpaySubscription(
  config: RazorpayConfig,
  args: { subscriptionId: string; cancelAtCycleEnd: boolean },
  fetchImpl: typeof fetch = fetch
): Promise<RazorpaySubscription> {
  const auth = Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64");
  const res = await fetchImpl(
    `https://api.razorpay.com/v1/subscriptions/${args.subscriptionId}/cancel`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cancel_at_cycle_end: args.cancelAtCycleEnd ? 1 : 0 }),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `razorpay_subscription_cancel_failed: HTTP ${res.status} ${text.slice(0, 200)}`
    );
  }
  return (await res.json()) as RazorpaySubscription;
}

/**
 * Verify a RazorPay webhook signature: HMAC-SHA256(rawBody, webhookSecret)
 * compared in constant time to the `x-razorpay-signature` header. MUST be
 * fed the EXACT raw request bytes (see the encapsulated raw-body parser
 * in routes/webhooks/razorpay.ts) — a re-serialization would not match.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  secret: string
): boolean {
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature ?? "", "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Verify a Standard-Checkout CALLBACK signature: HMAC-SHA256 of
 * `${orderId}|${paymentId}` keyed by the KEY SECRET (NOT the webhook
 * secret), compared in constant time to `razorpay_signature` from the
 * checkout success handler. This is RazorPay's client-handler
 * verification (docs: payment-gateway/web-integration/standard) and is
 * distinct from the webhook HMAC (which is over the raw webhook body).
 *
 * A valid signature proves RazorPay produced it for this exact
 * (order, payment) pair with our secret — a client cannot forge it. The
 * credited amount is still taken from our server-side `payments` row,
 * never from anything the client sends.
 */
export function verifyCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string
): boolean {
  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`, "utf8")
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature ?? "", "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
