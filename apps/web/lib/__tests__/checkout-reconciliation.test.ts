// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifySubscriptionStatus,
  clearPendingSubscriptionCheckout,
  getPreferredCurrency,
  markPendingSubscriptionCheckout,
  readPendingSubscriptionCheckout,
  setPreferredCurrency,
} from "../checkout-reconciliation";

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe("markPendingSubscriptionCheckout / readPendingSubscriptionCheckout", () => {
  it("round-trips tier + currency", () => {
    markPendingSubscriptionCheckout("pro", "USD");
    expect(readPendingSubscriptionCheckout()).toMatchObject({ tier: "pro", currency: "USD" });
  });

  it("returns null when nothing is pending", () => {
    expect(readPendingSubscriptionCheckout()).toBeNull();
  });

  it("clearPendingSubscriptionCheckout removes it", () => {
    markPendingSubscriptionCheckout("individual", "USD");
    clearPendingSubscriptionCheckout();
    expect(readPendingSubscriptionCheckout()).toBeNull();
  });

  it("treats a marker older than 1h as stale/abandoned, not pending", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    markPendingSubscriptionCheckout("promax", "USD");

    vi.setSystemTime(new Date("2026-01-01T01:00:01Z")); // 1h + 1s later
    expect(readPendingSubscriptionCheckout()).toBeNull();
  });

  it("a malformed stored value is treated as absent, not a crash", () => {
    localStorage.setItem("ss:pending-subscription-checkout", "{not json");
    expect(readPendingSubscriptionCheckout()).toBeNull();
  });
});

describe("getPreferredCurrency / setPreferredCurrency (m7 one-click mismatch recovery)", () => {
  it("defaults to USD when nothing has been set", () => {
    expect(getPreferredCurrency()).toBe("USD");
  });

  it("remembers a set preference across reads", () => {
    setPreferredCurrency("INR");
    expect(getPreferredCurrency()).toBe("INR");
  });

  it("ignores a corrupted stored value and falls back to USD", () => {
    localStorage.setItem("ss:preferred-currency", "GBP");
    expect(getPreferredCurrency()).toBe("USD");
  });
});

describe("classifySubscriptionStatus", () => {
  it("classifies active/authenticated as active", () => {
    expect(classifySubscriptionStatus("active")).toBe("active");
    expect(classifySubscriptionStatus("authenticated")).toBe("active");
  });

  it("classifies halted/cancelled as failed", () => {
    expect(classifySubscriptionStatus("halted")).toBe("failed");
    expect(classifySubscriptionStatus("cancelled")).toBe("failed");
  });

  it("classifies created/pending/null/unknown as pending (keep waiting, not a false failure)", () => {
    expect(classifySubscriptionStatus("created")).toBe("pending");
    expect(classifySubscriptionStatus("pending")).toBe("pending");
    expect(classifySubscriptionStatus(null)).toBe("pending");
    expect(classifySubscriptionStatus(undefined)).toBe("pending");
    expect(classifySubscriptionStatus("something_new_razorpay_added")).toBe("pending");
  });
});
