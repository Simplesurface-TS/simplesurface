/**
 * Studio unlock — INR currency support (m7 ride-along, no GST anywhere
 * per CEO ruling 2026-07-19). Covers only the currency behavior added to
 * POST /studio-unlock/order; the rest of the route had no prior coverage
 * and is unchanged by this addition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const razorpay = vi.hoisted(() => ({
  createRazorpayOrder: vi.fn(),
  getRazorpayConfig: vi.fn(),
  verifyCheckoutSignature: vi.fn(),
}));

vi.mock("../../../lib/payments/razorpay.js", () => ({
  ...razorpay,
  STUDIO_UNLOCK_PRICE_MINOR: { USD: 2400, INR: 210000 },
}));

vi.mock("../../../lib/studio-unlock/entitlement.js", () => ({
  getStudioEntitlementStatus: vi.fn(async () => ({ requestStatus: "approved" })),
}));

vi.mock("../../../lib/studio-unlock/fulfill.js", () => ({
  fulfillStudioUnlockByOrderId: vi.fn(),
}));

const insertedPayments = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock("../../../db/with-rls.js", () => ({
  withRLS: async (_db: unknown, _ctx: unknown, callback: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            async limit() {
              return [{ id: "account-1" }];
            },
          }),
        }),
      }),
      insert: () => ({
        values: async (row: Record<string, unknown>) => {
          insertedPayments.rows.push(row);
        },
      }),
    };
    return callback(tx);
  },
}));

import studioUnlockRoutes from "../index.js";

async function buildFastify(): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", {} as FastifyInstance["db"]);
  fastify.decorate("adminDb", {} as FastifyInstance["adminDb"]);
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
  await fastify.register(studioUnlockRoutes);
  return fastify;
}

beforeEach(() => {
  vi.resetAllMocks();
  insertedPayments.rows = [];
  razorpay.getRazorpayConfig.mockReturnValue({
    keyId: "rzp_test",
    keySecret: "secret",
    webhookSecret: null,
  });
  razorpay.createRazorpayOrder.mockImplementation(
    async (_config: unknown, args: { amountMinor: number; currency: string }) => ({
      id: "order_1",
      amount: args.amountMinor,
      currency: args.currency,
      status: "created",
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /studio-unlock/order — currency", () => {
  it("defaults to USD ($24) when no currency is given", async () => {
    const fastify = await buildFastify();
    const response = await fastify.inject({ method: "POST", url: "/studio-unlock/order" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ amountMinor: 2400, currency: "USD" });
    expect(razorpay.createRazorpayOrder).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amountMinor: 2400, currency: "USD" })
    );
    expect(insertedPayments.rows).toEqual([
      expect.objectContaining({ amountMinor: 2400, currency: "USD", kind: "studio_unlock" }),
    ]);

    await fastify.close();
  });

  it("charges ₹2,100 flat with no GST when INR is requested", async () => {
    const fastify = await buildFastify();
    const response = await fastify.inject({
      method: "POST",
      url: "/studio-unlock/order",
      payload: { currency: "INR" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ amountMinor: 210000, currency: "INR" });
    expect(razorpay.createRazorpayOrder).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amountMinor: 210000, currency: "INR" })
    );

    await fastify.close();
  });

  it("rejects an unsupported currency", async () => {
    const fastify = await buildFastify();
    const response = await fastify.inject({
      method: "POST",
      url: "/studio-unlock/order",
      payload: { currency: "GBP" },
    });

    expect(response.statusCode).toBe(400);
    expect(razorpay.createRazorpayOrder).not.toHaveBeenCalled();

    await fastify.close();
  });
});
