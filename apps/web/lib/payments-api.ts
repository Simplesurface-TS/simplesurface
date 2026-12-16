/**
 * Payments API client — RazorPay top-up checkout.
 *
 * Thin typed wrappers over the Phase-4 backend:
 *   GET  /payments/topup/packs    → published catalog (display)
 *   POST /payments/topup/order    → mint a RazorPay order (server-set amount)
 *   POST /payments/topup/confirm  → verify the checkout signature + settle
 *
 * The publishable key id is returned by the ORDER response (per-order),
 * so the client never needs a NEXT_PUBLIC_RAZORPAY_KEY_ID env var and
 * the key secret never leaves the server.
 */

import type { MoneyLines } from "@simplesurface/shared";
import { apiFetch } from "./api";

export type TopupPackId = "small" | "medium" | "large";
export type Currency = "INR" | "USD";

export interface TopupPack {
  credits: number;
  amountMinor: Record<Currency, number>;
}

export interface TopupPacksResponse {
  packs: Record<TopupPackId, TopupPack>;
  /**
   * The currency this payer sees and pays in, decided by the server: USD, or INR only when their billing is Indian
   * (they already paid in rupees here). Absent from an older API: USD.
   */
  currency?: Currency;
  /** The words around every amount (copy:money.LINES): a rupee payer reads `inr_checkout`. */
  lines?: MoneyLines;
}

export function fetchTopupPacks(): Promise<TopupPacksResponse> {
  return apiFetch<TopupPacksResponse>("/payments/topup/packs", { method: "GET" });
}

export interface TopupOrder {
  orderId: string;
  keyId: string;
  amountMinor: number;
  currency: Currency;
  credits: number;
  pack: TopupPackId;
}

/** Whose balance a top-up adds to: the caller's own, or their company's shared balance (admins only). */
export type TopupScope = "user" | "org";

/**
 * The order's currency is the server's (the same as the packs'): the client never picks it. `declinedPaymentId` is a
 * USD payment the server found declined on an Indian card (`checkDeclinedPayment`): the server checks it again and
 * prices the order in rupees.
 */
export function createTopupOrder(
  pack: TopupPackId,
  scope: TopupScope = "user",
  declinedPaymentId?: string
): Promise<TopupOrder> {
  return apiFetch<TopupOrder>("/payments/topup/order", {
    method: "POST",
    body: JSON.stringify({
      pack,
      ...(scope === "org" ? { scope } : {}),
      ...(declinedPaymentId ? { declinedPaymentId } : {}),
    }),
  });
}

/** Whether a failed USD payment was declined on an Indian card, so rupees are offered (`inr`). */
export function checkDeclinedPayment(paymentId: string): Promise<{ inr: boolean }> {
  return apiFetch<{ inr: boolean }>("/payments/topup/declined", {
    method: "POST",
    body: JSON.stringify({ razorpay_payment_id: paymentId }),
  });
}

export interface ConfirmResult {
  status: "granted" | "already_settled" | "no_row";
  creditsAdded: number;
  /** The new balance in US dollars, net of what the ledger carries (money M2). */
  balanceUsd: number | null;
}

export interface CheckoutSuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export function confirmTopup(success: CheckoutSuccess): Promise<ConfirmResult> {
  return apiFetch<ConfirmResult>("/payments/topup/confirm", {
    method: "POST",
    body: JSON.stringify(success),
  });
}

/**
 * The caller's OWN current subscription status. Used by checkout reconciliation (#27+E2 unification)
 * to resolve a pending subscription attempt against server truth rather
 * than trusting anything client-side about how the RazorPay redirect
 * resolved.
 */
export interface UserSubscriptionStatus {
  subscriptionStatus: string | null;
}

export function fetchUserSubscriptionStatus(): Promise<UserSubscriptionStatus> {
  return apiFetch<UserSubscriptionStatus>("/user/credits", { method: "GET" });
}
