import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Mock the fulfillment lib so we assert the webhook DISPATCH maps each
// RazorPay subscription event → the right call with the right fields
// (this is the payload-mapping layer; the money logic is covered in
// lib/credits/__tests__/subscription.test.ts).
const activateMock = vi.fn(async (..._a: unknown[]) => ({ updated: true }));
const chargeMock = vi.fn(async (..._a: unknown[]) => ({
  status: "granted",
  credits: 300,
  balanceAfter: 300,
}));
const markMock = vi.fn(async (..._a: unknown[]) => ({ updated: true }));
vi.mock("../../../lib/credits/subscription.js", () => ({
  activateSubscription: (...a: unknown[]) => activateMock(...a),
  recordSubscriptionCharge: (...a: unknown[]) => chargeMock(...a),
  markSubscriptionStatus: (...a: unknown[]) => markMock(...a),
}));

// Review M1: the webhook cancels a refused retired-plan subscription in RazorPay.
const cancelMock = vi.fn(async (..._a: unknown[]) => ({ id: "sub_old", status: "cancelled" }));
vi.mock("../../../lib/payments/razorpay.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getRazorpayConfig: () => ({ keyId: "rzp_test", keySecret: "s", webhookSecret: "w" }),
  cancelRazorpaySubscription: (...a: unknown[]) => cancelMock(...a),
}));

import { handleSubscriptionEvent, type RazorpayWebhookEvent } from "../razorpay.js";

const fastify = {
  adminDb: {},
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
} as unknown as FastifyInstance;

afterEach(() => {
  activateMock.mockClear();
  chargeMock.mockClear();
  markMock.mockClear();
  cancelMock.mockClear();
});

describe("handleSubscriptionEvent — retired plan links (review M1)", () => {
  const activated: RazorpayWebhookEvent = {
    event: "subscription.authenticated",
    payload: { subscription: { entity: { id: "sub_old", status: "authenticated" } } },
  };

  it("a refused activation is cancelled in RazorPay straight away", async () => {
    activateMock.mockResolvedValueOnce({
      updated: false,
      tier: null,
      refusedRetiredPlan: true,
    } as never);
    await handleSubscriptionEvent(fastify, activated);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(cancelMock.mock.calls[0]![1]).toEqual({
      subscriptionId: "sub_old",
      cancelAtCycleEnd: false,
    });
  });

  it("a payment kept as balance also cancels the subscription", async () => {
    chargeMock.mockResolvedValueOnce({
      status: "granted_as_balance",
      credits: 220,
      balanceAfter: 240,
    });
    await handleSubscriptionEvent(fastify, {
      event: "subscription.charged",
      payload: {
        subscription: { entity: { id: "sub_old" } },
        payment: { entity: { id: "pay_old", amount: 2000, currency: "USD" } },
      },
    });
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it("a normal activation of an existing subscriber cancels nothing", async () => {
    await handleSubscriptionEvent(fastify, activated);
    expect(cancelMock).not.toHaveBeenCalled();
  });
});

describe("handleSubscriptionEvent", () => {
  it("subscription.activated → activateSubscription with id/status/period/fallback", async () => {
    const event: RazorpayWebhookEvent = {
      event: "subscription.activated",
      payload: {
        subscription: {
          entity: {
            id: "sub_1",
            status: "active",
            current_end: 1800000000,
            notes: { accountId: "acc1" },
          },
        },
      },
    };
    await handleSubscriptionEvent(fastify, event);
    expect(activateMock).toHaveBeenCalledTimes(1);
    const arg = activateMock.mock.calls[0][1] as Record<string, unknown>;
    expect(arg.subscriptionId).toBe("sub_1");
    expect(arg.status).toBe("active");
    expect(arg.currentPeriodEnd).toBe(1800000000);
    expect(arg.fallbackAccountId).toBe("acc1");
    expect(chargeMock).not.toHaveBeenCalled();
  });

  it("subscription.charged → recordSubscriptionCharge with the PAYMENT id + amount/currency", async () => {
    const event: RazorpayWebhookEvent = {
      event: "subscription.charged",
      payload: {
        subscription: {
          entity: { id: "sub_1", current_end: 1800000000, notes: { accountId: "acc1" } },
        },
        payment: { entity: { id: "pay_xyz", amount: 200000, currency: "INR" } },
      },
    };
    await handleSubscriptionEvent(fastify, event);
    expect(chargeMock).toHaveBeenCalledTimes(1);
    const arg = chargeMock.mock.calls[0][1] as Record<string, unknown>;
    expect(arg.subscriptionId).toBe("sub_1");
    expect(arg.paymentId).toBe("pay_xyz");
    expect(arg.amountMinor).toBe(200000);
    expect(arg.currency).toBe("INR");
    expect(arg.fallbackAccountId).toBe("acc1");
  });

  it("subscription.charged WITHOUT a payment id → no grant attempt (avoids a null-keyed charge)", async () => {
    const event: RazorpayWebhookEvent = {
      event: "subscription.charged",
      payload: { subscription: { entity: { id: "sub_1" } } },
    };
    await handleSubscriptionEvent(fastify, event);
    expect(chargeMock).not.toHaveBeenCalled();
  });

  it("subscription.halted → markSubscriptionStatus", async () => {
    const event: RazorpayWebhookEvent = {
      event: "subscription.halted",
      payload: { subscription: { entity: { id: "sub_1", status: "halted" } } },
    };
    await handleSubscriptionEvent(fastify, event);
    expect(markMock).toHaveBeenCalledTimes(1);
    expect((markMock.mock.calls[0][1] as Record<string, unknown>).status).toBe("halted");
  });

  it("missing subscription id → no-op (no handler called)", async () => {
    await handleSubscriptionEvent(fastify, { event: "subscription.charged", payload: {} });
    expect(activateMock).not.toHaveBeenCalled();
    expect(chargeMock).not.toHaveBeenCalled();
    expect(markMock).not.toHaveBeenCalled();
  });
});
