/**
 * Shared credit-refresh signal.
 *
 * A window-level event name that any surface can broadcast to tell the
 * sidebar CreditChip to re-read the balance. Lives in its own tiny
 * module (not colocated with the TopUpDialog component) so non-component
 * consumers — notably `moe-prompt.tsx`'s SSE handling, which fires it on
 * `skill:completed` when a run settled a credit debit — can import the
 * constant without pulling the React/Razorpay dependency graph of the
 * dialog into a foundational module (and into node-env unit tests).
 *
 * Producers (broadcast):  TopUpDialog (on top-up settle), moe-prompt (an
 *                         answer's end, stopped, failed or re-priced),
 *                         the file-job store, a workflow job and a filing
 *                         (each at its end: money M2, every charge moves
 *                         the balance on screen without a reload),
 *                         CheckoutReconciliationSync (on a reconciled
 *                         subscription landing as active).
 * Consumer  (listen):     useCreditBalance (the chip and account menu),
 *                         Settings→Billing page (re-fetch GET /user/credits).
 *
 * #27 fix: `window.dispatchEvent(CustomEvent)` is same-document only — it
 * cannot reach a second tab, which was the entire "7 vs 10" cross-tab
 * staleness report. `broadcastCreditsRefresh`/`subscribeToCreditsRefresh`
 * replace direct dispatch/listen call sites with a pair that ALSO relays
 * over `localStorage` (the native `storage` event fires in every OTHER
 * open tab on the same origin, never the tab that wrote the key — exactly
 * the cross-tab channel `dispatchEvent` can't provide). Same-tab consumers
 * keep working unchanged via the underlying CustomEvent.
 */
export const CREDITS_REFRESH_EVENT = "credits:refresh";

const CROSS_TAB_PING_KEY = "ss:credits-refresh-ping";

/**
 * What a refresh may carry: the balance as the server stated it when a charge settled (a Moe turn's spend:settled
 * frame), so the chip shows it at once. Same tab only: another tab may show another account, and reads its own.
 */
export interface CreditsRefreshDetail {
  balanceUsd: number;
}

/** Broadcast a credit-refresh signal to this tab AND every other open tab. */
export function broadcastCreditsRefresh(detail?: CreditsRefreshDetail): void {
  window.dispatchEvent(new CustomEvent(CREDITS_REFRESH_EVENT, detail ? { detail } : undefined));
  try {
    // The value doesn't matter — only the write (and its storage event in
    // OTHER tabs) does. Timestamped so two rapid broadcasts still each
    // produce a distinct value (a same-value set can be coalesced by some
    // browsers and wouldn't fire a second `storage` event).
    localStorage.setItem(CROSS_TAB_PING_KEY, String(Date.now()));
  } catch {
    // Storage unavailable (private browsing, quota, etc.) — same-tab
    // dispatch above still delivers; cross-tab sync degrades silently.
  }
}

/** Listen for a credit-refresh signal from this tab OR any other open tab. */
export function subscribeToCreditsRefresh(
  onRefresh: (detail?: CreditsRefreshDetail) => void
): () => void {
  const onCustomEvent = (e: Event) => {
    const d = (e as CustomEvent<CreditsRefreshDetail | null>).detail;
    onRefresh(d && Number.isFinite(d.balanceUsd) ? d : undefined);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === CROSS_TAB_PING_KEY) onRefresh();
  };
  window.addEventListener(CREDITS_REFRESH_EVENT, onCustomEvent);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CREDITS_REFRESH_EVENT, onCustomEvent);
    window.removeEventListener("storage", onStorage);
  };
}
