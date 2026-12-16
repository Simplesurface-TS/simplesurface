import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const razorpay = vi.hoisted(() => ({
  cancelRazorpaySubscription: vi.fn(),
  createRazorpayOrder: vi.fn(),
  getRazorpayConfig: vi.fn(),
  verifyCheckoutSignature: vi.fn(),
  fetchRazorpayPayment: vi.fn(),
}));

vi.mock("../../../lib/payments/razorpay.js", () => ({
  ...razorpay,
  TOPUP_PRICING: {},
  RAZORPAY_PAYMENT_ID: /^pay_[A-Za-z0-9]{6,40}$/,
}));

const accountFixture = vi.hoisted(() => ({
  current: {
    id: "account-1",
    status: "free" as string,
    subscriptionId: null as string | null,
    plan: "free" as string,
  },
}));

vi.mock("../../../db/with-rls.js", () => ({
  withRLS: async (
    _db: unknown,
    _context: unknown,
    callback: (tx: {
      select: () => {
        from: () => unknown;
      };
    }) => Promise<unknown>
  ) => {
    const chain = {
      from: () => chain,
      where: () => chain,
      async limit() {
        return [accountFixture.current];
      },
    };
    return callback({ select: () => chain });
  },
}));

vi.mock("../../webhooks/razorpay.js", () => ({
  fulfillTopupByOrderId: vi.fn(),
}));

import paymentsRoutes from "../index.js";

function makeAdminDb(updates: Array<Record<string, unknown>>): FastifyInstance["adminDb"] {
  return {
    update() {
      return {
        set(values: Record<string, unknown>) {
          updates.push(values);
          return {
            async where() {},
          };
        },
      };
    },
  } as unknown as FastifyInstance["adminDb"];
}

async function buildFastify() {
  const updates: Array<Record<string, unknown>> = [];
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", {} as FastifyInstance["db"]);
  fastify.decorate("adminDb", makeAdminDb(updates));
  fastify.decorate("authenticate", async (request) => {
    request.authUser = {
      id: "user-1",
      clerkUserId: "clerk_user-1",
      email: "user-1@example.test",
      displayName: "User One",
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(paymentsRoutes);
  return { fastify, updates };
}

beforeEach(() => {
  vi.resetAllMocks();
  accountFixture.current = {
    id: "account-1",
    status: "free",
    subscriptionId: null,
    plan: "free",
  };
  razorpay.getRazorpayConfig.mockReturnValue({
    keyId: "rzp_test",
    keySecret: "secret",
    webhookSecret: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("monthly plans retired (launch blocker 1)", () => {
  it.each([
    ["/payments/subscribe", { tier: "pro", currency: "INR" }],
    ["/payments/subscription/change-tier", { tier: "pro", currency: "USD" }],
  ])("POST %s answers 410 plans_retired and never reaches RazorPay", async (url, payload) => {
    const { fastify, updates } = await buildFastify();

    const response = await fastify.inject({ method: "POST", url, payload });

    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual({ error: "plans_retired" });
    expect(razorpay.getRazorpayConfig).not.toHaveBeenCalled();
    expect(updates).toEqual([]);

    await fastify.close();
  });

  it("GET /payments/subscription reports nothing to buy", async () => {
    const { fastify } = await buildFastify();

    const response = await fastify.inject({ method: "GET", url: "/payments/subscription" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ configured: false, retired: true });

    await fastify.close();
  });
});

describe("POST /payments/subscription/cancel — kept for a subscription that already exists", () => {
  it("cancels an active subscription at cycle end", async () => {
    accountFixture.current = {
      id: "account-1",
      status: "active",
      subscriptionId: "sub_live_1",
      plan: "pro",
    };
    razorpay.cancelRazorpaySubscription.mockResolvedValue({
      id: "sub_live_1",
      entity: "subscription",
      plan_id: "plan_EXAMPLE00000002",
      status: "active",
      short_url: null,
      current_end: null,
    });
    const { fastify } = await buildFastify();

    const response = await fastify.inject({
      method: "POST",
      url: "/payments/subscription/cancel",
    });

    expect(response.statusCode).toBe(200);
    expect(razorpay.cancelRazorpaySubscription).toHaveBeenCalledWith(expect.anything(), {
      subscriptionId: "sub_live_1",
      cancelAtCycleEnd: true,
    });

    await fastify.close();
  });

  it("answers 409 when there is no active subscription", async () => {
    const { fastify } = await buildFastify();

    const response = await fastify.inject({
      method: "POST",
      url: "/payments/subscription/cancel",
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "no_active_subscription" });
    expect(razorpay.cancelRazorpaySubscription).not.toHaveBeenCalled();

    await fastify.close();
  });
});
