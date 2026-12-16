/**
 * final-fixes R2 should-fix 4 — a first-time payer whose Indian-issued card declines a USD payment is offered INR, on a
 * real database (the owner check is the payer's own RLS).
 *
 * POST /payments/topup/declined reads the failed payment from RazorPay (faked here: no network) and answers
 * `{ inr: true }` only for a failed USD card payment with `international: false` on the caller's own top-up order. The
 * order route then prices the order in rupees for that declined payment id, and refuses it otherwise.
 * Gated by DATABASE_URL.
 */
import "dotenv/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import type { AuthUser } from "../../../plugins/clerk-auth.js";

const razorpay = vi.hoisted(() => ({
  payments: new Map<string, Record<string, unknown>>(),
  orders: [] as { amountMinor: number; currency: string }[],
}));

vi.mock("../../../lib/payments/razorpay.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../../lib/payments/razorpay.js"
  );
  return {
    ...actual,
    getRazorpayConfig: () => ({ keyId: "rzp_test_key", keySecret: "test_secret" }),
    createRazorpayOrder: async (_c: unknown, args: { amountMinor: number; currency: string }) => {
      razorpay.orders.push(args);
      return { id: `order_inr_${razorpay.orders.length}_${Date.now()}` };
    },
    fetchRazorpayPayment: async (_c: unknown, id: string) => {
      const p = razorpay.payments.get(id);
      if (!p) throw new Error("razorpay_payment_fetch_failed: HTTP 400");
      return p;
    },
  };
});

import paymentsRoutes from "../index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Add funds — INR after a USD decline on an Indian card", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;
  const runtimeDb = drizzle(runtime) as unknown as Database;
  const suffix = Math.random().toString(36).slice(2, 10);

  const payerId = randomUUID();
  const otherId = randomUUID();
  const usdOrder = `order_usd_${suffix}`;
  const indianDecline = `pay_in${suffix}`;
  const foreignDecline = `pay_fx${suffix}`;

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${payerId}, ${`inr_payer_${suffix}@test.local`}, 'Payer', ${`inr_payer_${suffix}`}),
      (${otherId}, ${`inr_other_${suffix}@test.local`}, 'Other', ${`inr_other_${suffix}`})`;
    const [acc] =
      await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${payerId}, 'payg', 0) RETURNING id`;
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${otherId}, 'payg', 0)`;
    // The payer's first order, in dollars (they have never paid in rupees).
    await migrator`INSERT INTO payments (user_id, account_id, kind, pack, credits, amount_minor, currency, status, razorpay_order_id)
      VALUES (${payerId}, ${acc!.id}, 'topup', 'small', 100, 1000, 'USD', 'created', ${usdOrder})`;
  });

  beforeEach(() => {
    razorpay.orders.length = 0;
    razorpay.payments.clear();
    const failed = { status: "failed", currency: "USD", method: "card", order_id: usdOrder };
    razorpay.payments.set(indianDecline, { id: indianDecline, ...failed, international: false });
    razorpay.payments.set(foreignDecline, { id: foreignDecline, ...failed, international: true });
  });

  afterAll(async () => {
    await migrator`DELETE FROM payments WHERE user_id IN (${payerId}, ${otherId})`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN (${payerId}, ${otherId})`;
    await migrator`DELETE FROM users WHERE id IN (${payerId}, ${otherId})`;
    await migrator.end();
    await runtime.end();
  });

  function caller(id: string): AuthUser {
    return {
      id,
      clerkUserId: `clerk_${id}`,
      email: `${id}@test.local`,
      displayName: null,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  }

  async function buildFastify(authUser: AuthUser): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", runtimeDb as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", migratorDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = authUser;
    });
    await fastify.register(paymentsRoutes);
    return fastify;
  }

  const declined = (f: FastifyInstance, id: string) =>
    f.inject({
      method: "POST",
      url: "/payments/topup/declined",
      payload: { razorpay_payment_id: id },
    });
  const order = (f: FastifyInstance, extra: Record<string, unknown> = {}) =>
    f.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", ...extra },
    });

  it("an Indian card's USD decline offers INR, and the order is then in rupees", async () => {
    const fastify = await buildFastify(caller(payerId));
    const res = await declined(fastify, indianDecline);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ inr: true });
    const inr = await order(fastify, { declinedPaymentId: indianDecline });
    expect(inr.statusCode).toBe(200);
    expect(inr.json()).toMatchObject({ currency: "INR", amountMinor: 90000, credits: 100 });
    expect(razorpay.orders).toEqual([
      expect.objectContaining({ currency: "INR", amountMinor: 90000 }),
    ]);
    await fastify.close();
  });

  it("a foreign card's decline offers no INR, and the order refuses rupees for it", async () => {
    const fastify = await buildFastify(caller(payerId));
    const res = await declined(fastify, foreignDecline);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ inr: false });
    const refused = await order(fastify, { declinedPaymentId: foreignDecline });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: "inr_not_offered" });
    expect(razorpay.orders).toEqual([]);
    await fastify.close();
  });

  it("a payment not declined (captured) offers no INR", async () => {
    razorpay.payments.set(indianDecline, {
      ...razorpay.payments.get(indianDecline)!,
      status: "captured",
    });
    const fastify = await buildFastify(caller(payerId));
    expect((await declined(fastify, indianDecline)).json()).toEqual({ inr: false });
    await fastify.close();
  });

  it("someone else's declined payment is not theirs (404), for the check and the order", async () => {
    const fastify = await buildFastify(caller(otherId));
    const res = await declined(fastify, indianDecline);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "order_not_found" });
    const refused = await order(fastify, { declinedPaymentId: indianDecline });
    expect(refused.statusCode).toBe(404);
    expect(razorpay.orders).toEqual([]);
    await fastify.close();
  });

  it("without a declined payment the order stays in dollars", async () => {
    const fastify = await buildFastify(caller(payerId));
    const usd = await order(fastify);
    expect(usd.statusCode).toBe(200);
    expect(usd.json()).toMatchObject({ currency: "USD", amountMinor: 1000 });
    await fastify.close();
  });

  it("a malformed payment id is refused before RazorPay is asked (400)", async () => {
    const fastify = await buildFastify(caller(payerId));
    const res = await declined(fastify, "../orders");
    expect(res.statusCode).toBe(400);
    await fastify.close();
  });
});
