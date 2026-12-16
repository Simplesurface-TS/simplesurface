/**
 * RazorPay Standard Checkout loader + typed promise wrapper.
 *
 * Loads `checkout.js` on demand (once) and opens the hosted payment
 * modal, resolving with the success payload or rejecting on dismiss /
 * failure. No secrets here — the publishable key id is passed in from
 * the order response.
 */

import type { CheckoutSuccess } from "./payments-api";

const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

interface RazorpayInstance {
  open: () => void;
  close: () => void;
  on: (event: "payment.failed", handler: (resp: unknown) => void) => void;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name?: string;
  description?: string;
  prefill?: { name?: string; email?: string };
  theme?: { color?: string };
  handler: (resp: CheckoutSuccess) => void;
  modal?: { ondismiss?: () => void };
}

type RazorpayCtor = new (options: RazorpayOptions) => RazorpayInstance;

function getRazorpayCtor(): RazorpayCtor | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay ?? null;
}

let loadPromise: Promise<void> | null = null;

/** Inject checkout.js once; resolves when `window.Razorpay` is ready. */
export function loadRazorpayCheckout(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("no_window"));
  if (getRazorpayCtor()) return Promise.resolve();
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SRC}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("checkout_script_failed")));
      if (getRazorpayCtor()) resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loadPromise = null; // allow a retry on a later click
      reject(new Error("checkout_script_failed"));
    };
    document.body.appendChild(script);
  });
  return loadPromise;
}

export interface OpenCheckoutArgs {
  keyId: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  description?: string;
  prefill?: { name?: string; email?: string };
  /**
   * Close the modal and reject on `payment.failed`. Add funds sets this so a declined dollar
   * payment can be offered again in rupees (a new order). Studio unlock leaves it off: a
   * decline keeps Checkout open so the same $24 order can be retried, and a later success
   * still resolves.
   */
  closeOnFailure?: boolean;
}

export class CheckoutDismissedError extends Error {
  constructor() {
    super("checkout_dismissed");
    this.name = "CheckoutDismissedError";
  }
}

/**
 * A payment RazorPay reported as failed (`payment.failed`). The message is RazorPay's description (as before); the
 * failed payment's id lets the server read why (POST /payments/topup/declined).
 */
export class CheckoutFailedError extends Error {
  readonly code: string | null;
  readonly reason: string | null;
  readonly paymentId: string | null;
  readonly orderId: string | null;
  constructor(e: {
    description?: string;
    code?: string;
    reason?: string;
    metadata?: { payment_id?: string; order_id?: string };
  }) {
    super(e.description || "payment_failed");
    this.name = "CheckoutFailedError";
    this.code = e.code ?? null;
    this.reason = e.reason ?? null;
    this.paymentId = e.metadata?.payment_id ?? null;
    this.orderId = e.metadata?.order_id ?? null;
  }
}

/**
 * Open the RazorPay modal for an existing order. Resolves with the
 * three values the success handler returns; rejects with
 * `CheckoutDismissedError` if the user closes the modal. `payment.failed` rejects with
 * `CheckoutFailedError` and closes the modal only when `closeOnFailure` is set (Add funds).
 * Otherwise the modal stays open: the analyst can retry the same order, and success still resolves.
 */
export async function openRazorpayCheckout(args: OpenCheckoutArgs): Promise<CheckoutSuccess> {
  await loadRazorpayCheckout();
  const Ctor = getRazorpayCtor();
  if (!Ctor) throw new Error("checkout_unavailable");

  return new Promise<CheckoutSuccess>((resolve, reject) => {
    let settled = false;
    const rzp = new Ctor({
      key: args.keyId,
      amount: args.amountMinor,
      currency: args.currency,
      order_id: args.orderId,
      name: "Simplesurface",
      description: args.description ?? "Add funds",
      prefill: args.prefill,
      theme: { color: "#1a1a1a" },
      handler: (resp) => {
        settled = true;
        resolve(resp);
      },
      modal: {
        ondismiss: () => {
          if (!settled) reject(new CheckoutDismissedError());
        },
      },
    });
    rzp.on("payment.failed", (resp) => {
      if (!args.closeOnFailure) return;
      settled = true;
      const error = (resp as { error?: ConstructorParameters<typeof CheckoutFailedError>[0] })
        ?.error;
      try {
        rzp.close();
      } catch {
        // Already closed: nothing to do.
      }
      reject(new CheckoutFailedError(error ?? {}));
    });
    rzp.open();
  });
}
