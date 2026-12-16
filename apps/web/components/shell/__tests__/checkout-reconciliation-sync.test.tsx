// @vitest-environment jsdom

/**
 * CheckoutReconciliationSync — the #27+E2+mismatch+World-3 unification.
 * No return route to test (there isn't one by design — see
 * lib/checkout-reconciliation.ts); this exercises the marker-driven
 * reconciliation directly: nothing pending → no-op, active → success +
 * refresh broadcast, halted/cancelled → honest failure (no silent
 * World-3-style disappearance), and a bounded poll that gives up
 * honestly rather than hanging forever.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const { mockAuthState, toastMock, fetchStatusMock, broadcastMock, anomalyMock, setCurrencyMock } =
  vi.hoisted(() => ({
    mockAuthState: { isLoaded: true, isSignedIn: true } as {
      isLoaded: boolean;
      isSignedIn: boolean;
    },
    toastMock: vi.fn((_message: string, _opts?: Record<string, unknown>) => "toast-id"),
    fetchStatusMock: vi.fn(),
    broadcastMock: vi.fn(),
    anomalyMock: vi.fn(),
    setCurrencyMock: vi.fn(),
  }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => mockAuthState,
}));
// Partial mock — only `toast` is stubbed. Everything else (Button, cn,
// …) must stay real, otherwise any component in the tree that renders a
// design-system element gets `undefined`.
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toast: toastMock,
}));
vi.mock("@/lib/payments-api", () => ({
  fetchUserSubscriptionStatus: () => fetchStatusMock(),
}));
vi.mock("@/lib/credits-events", () => ({
  broadcastCreditsRefresh: () => broadcastMock(),
}));
// Real marker/classify logic stays real (already unit-tested separately);
// only the anomaly beacon — a fire-and-forget sendBeacon/fetch — is
// stubbed so it's assertable and doesn't hit the network in jsdom.
vi.mock("@/lib/checkout-reconciliation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/checkout-reconciliation")>();
  return {
    ...actual,
    reportCheckoutReconciliationAnomaly: anomalyMock,
    setPreferredCurrency: setCurrencyMock,
  };
});

import {
  CheckoutReconciliationSync,
  RETIRED_PLAN_CHECKOUT_MESSAGE,
} from "../checkout-reconciliation-sync";
import {
  markPendingSubscriptionCheckout,
  readPendingSubscriptionCheckout,
} from "@/lib/checkout-reconciliation";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("CheckoutReconciliationSync", () => {
  it("does nothing when no checkout is pending", async () => {
    render(<CheckoutReconciliationSync />);
    await new Promise((r) => setTimeout(r, 0));
    expect(toastMock).not.toHaveBeenCalled();
    expect(fetchStatusMock).not.toHaveBeenCalled();
  });

  it("does nothing while signed out, even with a pending marker", async () => {
    mockAuthState.isSignedIn = false;
    markPendingSubscriptionCheckout("pro", "USD");

    render(<CheckoutReconciliationSync />);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchStatusMock).not.toHaveBeenCalled();
    mockAuthState.isSignedIn = true;
  });

  it("on active status: shows a success toast, clears the marker, broadcasts a refresh", async () => {
    markPendingSubscriptionCheckout("pro", "USD");
    fetchStatusMock.mockResolvedValue({ subscriptionStatus: "active" });

    render(<CheckoutReconciliationSync />);

    await waitFor(() => expect(broadcastMock).toHaveBeenCalledTimes(1));
    expect(readPendingSubscriptionCheckout()).toBeNull();
    const messages = toastMock.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => /subscribed/i.test(m))).toBe(true);
  });

  it("on halted/cancelled: shows an honest failure toast (not silent), clears the marker, does NOT broadcast a refresh", async () => {
    markPendingSubscriptionCheckout("individual", "USD");
    fetchStatusMock.mockResolvedValue({ subscriptionStatus: "cancelled" });

    render(<CheckoutReconciliationSync />);

    await waitFor(() => expect(readPendingSubscriptionCheckout()).toBeNull());
    expect(broadcastMock).not.toHaveBeenCalled();
    const messages = toastMock.mock.calls.map((c) => String(c[0]));
    expect(messages).toContain(RETIRED_PLAN_CHECKOUT_MESSAGE);
    // Countable, per the CPO ruling — a failure is never silent server-side either.
    expect(anomalyMock).toHaveBeenCalledWith("failed", { tier: "individual", currency: "USD" });
  });

  it("review M1: a checkout that did not activate gets the plain retired-plan message, with no action", async () => {
    for (const currency of ["USD", "INR"] as const) {
      toastMock.mockClear();
      markPendingSubscriptionCheckout("individual", currency);
      fetchStatusMock.mockResolvedValue({ subscriptionStatus: "cancelled" });

      const { unmount } = render(<CheckoutReconciliationSync />);

      await waitFor(() => expect(readPendingSubscriptionCheckout()).toBeNull());
      const call = toastMock.mock.calls.find((c) => c[0] === RETIRED_PLAN_CHECKOUT_MESSAGE);
      expect(call).toBeDefined();
      expect((call?.[1] as { action?: unknown } | undefined)?.action).toBeUndefined();
      unmount();
    }
  });

  it("keeps polling on a pending status, then resolves once it flips active", async () => {
    vi.useFakeTimers();
    markPendingSubscriptionCheckout("pro", "USD");
    fetchStatusMock
      .mockResolvedValueOnce({ subscriptionStatus: "created" })
      .mockResolvedValueOnce({ subscriptionStatus: "created" })
      .mockResolvedValueOnce({ subscriptionStatus: "active" });

    render(<CheckoutReconciliationSync />);

    // Flush the first (immediate) attempt.
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchStatusMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchStatusMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchStatusMock).toHaveBeenCalledTimes(3);
    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(readPendingSubscriptionCheckout()).toBeNull();
  });

  it("gives up honestly after the bounded poll window — never a silent infinite hang, marker left for the next app load", async () => {
    vi.useFakeTimers();
    markPendingSubscriptionCheckout("pro", "USD");
    fetchStatusMock.mockResolvedValue({ subscriptionStatus: "created" });

    render(<CheckoutReconciliationSync />);

    // 12 attempts total: 1 immediate + 11 more spaced by the poll interval,
    // plus one more interval to flush the trailing sleep after the final
    // (still-pending) attempt before the loop exits and gives up.
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(4000);
    }

    expect(fetchStatusMock).toHaveBeenCalledTimes(12);
    expect(broadcastMock).not.toHaveBeenCalled();
    // Marker intentionally NOT cleared — the next app load resumes reconciliation.
    expect(readPendingSubscriptionCheckout()).not.toBeNull();
    const messages = toastMock.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => /haven.t heard back/i.test(m))).toBe(true);
    // Countable, per the CPO ruling — a give-up is never a silent hang.
    expect(anomalyMock).toHaveBeenCalledWith("poll_exhausted", {
      tier: "pro",
      currency: "USD",
    });
  });
});
