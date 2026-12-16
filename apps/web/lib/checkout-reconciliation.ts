/**
 * Subscription checkout reconciliation (#27 + E2 + currency-mismatch +
 * World-3 unification).
 *
 * Top-ups use RazorPay's embedded Checkout.js modal — no navigation, a
 * synchronous confirm call right after payment. Subscriptions instead do
 * a full-page redirect to RazorPay's hosted authorization page
 * (`window.location.href = shortUrl`), which destroys the React tab.
 * Fulfillment lands later via the `subscription.charged`/`.halted`/
 * `.cancelled`/`.pending` webhook, entirely invisible to whatever the
 * user does next — the exact shape of the July-12 "World 3" incident
 * (auth failed twice, subscription cancelled, no explanation surfaced)
 * and of E2 (payment completes, user lands back on a stale dialog with
 * no acknowledgement).
 *
 * RazorPay's subscription-creation API isn't confirmed to support a
 * redirect/callback URL (undocumented at the depth checked), so this
 * does NOT depend on landing on any particular return route. Instead: a
 * marker is written to localStorage right before the redirect: THE NEXT
 * time this origin loads in any tab — the same tab coming back, a
 * different tab, or a fresh session — reconciliation runs, reads the
 * account's own authoritative `subscriptionStatus`
 * (GET /user/credits), and resolves to an honest outcome. No dependency
 * on an unverified RazorPay parameter.
 */

const PENDING_KEY = "ss:pending-subscription-checkout";
const MAX_MARKER_AGE_MS = 60 * 60 * 1000; // 1h — an older marker is stale/abandoned, not "pending"

export interface PendingSubscriptionCheckout {
  tier: string;
  currency: string;
  startedAt: number;
}

export function markPendingSubscriptionCheckout(tier: string, currency: string): void {
  try {
    const marker: PendingSubscriptionCheckout = { tier, currency, startedAt: Date.now() };
    localStorage.setItem(PENDING_KEY, JSON.stringify(marker));
  } catch {
    // Storage unavailable — reconciliation simply won't have anything to
    // find on return. The checkout itself is unaffected either way.
  }
}

export function readPendingSubscriptionCheckout(): PendingSubscriptionCheckout | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingSubscriptionCheckout>;
    if (
      typeof parsed.tier !== "string" ||
      typeof parsed.currency !== "string" ||
      typeof parsed.startedAt !== "number"
    ) {
      return null;
    }
    if (Date.now() - parsed.startedAt > MAX_MARKER_AGE_MS) return null;
    return { tier: parsed.tier, currency: parsed.currency, startedAt: parsed.startedAt };
  } catch {
    return null;
  }
}

export function clearPendingSubscriptionCheckout(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing to do — worst case a stale marker is re-read next load and
    // discarded by the age check above.
  }
}

export const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "authenticated"]);
export const FAILED_SUBSCRIPTION_STATUSES = new Set(["halted", "cancelled"]);

export type ReconciliationOutcome = "active" | "failed" | "pending";

export function classifySubscriptionStatus(
  status: string | null | undefined
): ReconciliationOutcome {
  if (status && ACTIVE_SUBSCRIPTION_STATUSES.has(status)) return "active";
  if (status && FAILED_SUBSCRIPTION_STATUSES.has(status)) return "failed";
  return "pending";
}

const PREFERRED_CURRENCY_KEY = "ss:preferred-currency";

/**
 * One-click currency-mismatch recovery (m7 deliverable, CPO ruling
 * 2026-07-18/19 — tracked as its own item, not closed by #722). A failed
 * USD subscription attempt can't be diagnosed as a currency mismatch from
 * `subscriptionStatus` alone, but the recovery action doesn't need a
 * diagnosis: setting a preferred currency here is read by TopUpDialog as
 * its initial currency-toggle selection on next open, so "switch to INR"
 * really does default the buyer straight to INR next time, without
 * requiring a cross-component "open this dialog now" command bus.
 */
export function setPreferredCurrency(currency: "USD" | "INR"): void {
  try {
    localStorage.setItem(PREFERRED_CURRENCY_KEY, currency);
  } catch {
    // Best-effort — worst case the buyer's next Buy Credits open defaults
    // to USD as it always has, and they re-pick INR from the toggle.
  }
}

export function getPreferredCurrency(): "USD" | "INR" {
  try {
    const stored = localStorage.getItem(PREFERRED_CURRENCY_KEY);
    return stored === "INR" ? "INR" : "USD";
  } catch {
    return "USD";
  }
}

export type ReconciliationAnomalyReason = "poll_exhausted" | "failed";

/**
 * Countable observability for an honest-but-unresolved reconciliation
 * (CPO ruling: "never a silent give-up"). Mirrors `reportResumeAnomaly`
 * (lib/resume-anomaly.ts) exactly — sendBeacon-primary / keepalive-fetch
 * fallback, console.warn always, best-effort (never breaks the caller).
 * The one observability sink live in prod is server stdout → Cloud
 * Logging, so this is a POST to a tiny Next.js route, not a client-only
 * console line.
 */
export function reportCheckoutReconciliationAnomaly(
  reason: ReconciliationAnomalyReason,
  detail: { tier: string; currency: string }
): void {
  // eslint-disable-next-line no-console
  console.warn(`[payments] checkout reconciliation anomaly (${reason})`, detail);
  try {
    if (typeof window === "undefined") return;
    const body = JSON.stringify({ reason, tier: detail.tier, currency: detail.currency });
    const nav = window.navigator as Navigator & {
      sendBeacon?: (url: string, data?: BodyInit) => boolean;
    };
    if (typeof nav.sendBeacon === "function") {
      nav.sendBeacon("/api/checkout-reconciliation-anomaly", body);
    } else {
      void fetch("/api/checkout-reconciliation-anomaly", {
        method: "POST",
        body,
        keepalive: true,
        headers: { "content-type": "application/json" },
      }).catch(() => {});
    }
  } catch {
    /* telemetry is best-effort — never let it break reconciliation itself */
  }
}
