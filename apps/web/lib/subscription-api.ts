/**
 * Subscription client — cancel only. Monthly plans are retired (launch
 * blocker 1): nothing can be started or switched any more, but a
 * subscription that already exists can still be cancelled from
 * Settings → Billing.
 */

import { apiFetch } from "./api";

export interface CancelSubscriptionResult {
  subscriptionId: string;
  status: string;
}

/** Cancel at cycle end — access continues through the already-paid period. */
export function cancelSubscription(): Promise<CancelSubscriptionResult> {
  return apiFetch<CancelSubscriptionResult>("/payments/subscription/cancel", { method: "POST" });
}
