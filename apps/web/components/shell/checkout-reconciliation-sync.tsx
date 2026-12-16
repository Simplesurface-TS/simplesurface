"use client";

/**
 * Reconciles a pending subscription checkout on app load (#27 + E2 +
 * currency-mismatch + World-3 unification — see lib/checkout-reconciliation.ts
 * for the full "why" and lib/credits-events.ts for the cross-tab #27 fix).
 *
 * Mounted once in the root layout (mirrors DarkModeSync's pattern) so it
 * runs regardless of which page the user lands on after RazorPay's
 * hosted checkout — there is no dependency on a specific return route.
 */

import { useEffect, useRef } from "react";
import { useAuth } from "@clerk/nextjs";
import { toast } from "@simplesurface/ui";
import { fetchUserSubscriptionStatus } from "@/lib/payments-api";
import {
  classifySubscriptionStatus,
  clearPendingSubscriptionCheckout,
  readPendingSubscriptionCheckout,
  reportCheckoutReconciliationAnomaly,
} from "@/lib/checkout-reconciliation";
import { broadcastCreditsRefresh } from "@/lib/credits-events";

/** Shown when an old subscription checkout ends without activating (review M1). */
export const RETIRED_PLAN_CHECKOUT_MESSAGE =
  "Monthly plans have ended, so this subscription wasn't started. If a payment went through, it has been added to your balance.";

const POLL_INTERVAL_MS = 4000;
const MAX_POLL_ATTEMPTS = 12; // ~48s bounded wait — never hangs silently forever

export function CheckoutReconciliationSync() {
  const { isLoaded, isSignedIn } = useAuth();
  const ranRef = useRef(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || ranRef.current) return;
    const pending = readPendingSubscriptionCheckout();
    if (!pending) return;
    ranRef.current = true;

    let cancelled = false;
    const dismissId = toast(`Confirming your ${pending.tier} subscription…`, {
      duration: Infinity,
    });

    (async () => {
      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
        if (cancelled) return;
        let status: string | null = null;
        try {
          const info = await fetchUserSubscriptionStatus();
          status = info.subscriptionStatus;
        } catch {
          // Transient fetch failure — treat as still-pending, keep polling
          // rather than declaring failure on a network blip.
        }
        const outcome = classifySubscriptionStatus(status);
        if (outcome === "active") {
          clearPendingSubscriptionCheckout();
          broadcastCreditsRefresh();
          toast(`You're subscribed — welcome to the ${pending.tier} plan.`, { id: dismissId });
          return;
        }
        if (outcome === "failed") {
          clearPendingSubscriptionCheckout();
          reportCheckoutReconciliationAnomaly("failed", {
            tier: pending.tier,
            currency: pending.currency,
          });
          // Review M1: monthly plans are retired, so a subscription checkout
          // that did not activate is refused server-side (a payment that
          // still went through is kept as balance). Say so plainly.
          toast(RETIRED_PLAN_CHECKOUT_MESSAGE, { id: dismissId });
          return;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
      // Bounded wait exhausted — honest "still unresolved" rather than a
      // silent hang or a false failure. The marker is intentionally left
      // in place so the NEXT app load resumes reconciliation, and this
      // outcome is logged (countable, not silent) via the anomaly beacon.
      reportCheckoutReconciliationAnomaly("poll_exhausted", {
        tier: pending.tier,
        currency: pending.currency,
      });
      toast(
        "We haven't heard back from the payment provider yet — your funds will appear automatically if the payment completed.",
        { id: dismissId }
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn]);

  return null;
}
