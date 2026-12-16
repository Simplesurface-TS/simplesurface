/**
 * Launch A-N5 — "Set up your company's balance" is Add funds for the company, on a real database.
 *
 * POST /payments/topup/order with `scope: "org"`:
 *   - an admin of a real company with no shared balance gets an order, and the company's pool account is made
 *     (plan 'org', no starting balance, exactly as the admin console makes it), the order paying into it;
 *   - a member is refused (403), and nothing is made;
 *   - a personal workspace has no company to pay for (404), and neither has one person in a non-personal org
 *     (11 Nov: a solo analyst was given a second, "company" balance); an existing pool can still be topped up.
 * POST /payments/topup/confirm then settles into the company pool and reports ITS balance.
 *
 * RazorPay itself is faked (no network); the pack prices are the real ones. Gated by DATABASE_URL.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { creditAccounts, payments } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";
import type { AuthUser } from "../../../plugins/clerk-auth.js";

const razorpay = vi.hoisted(() => ({
  orders: 0,
}));

vi.mock("../../../lib/payments/razorpay.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../../lib/payments/razorpay.js"
  );
  return {
    ...actual,
    getRazorpayConfig: () => ({ keyId: "rzp_test_key", keySecret: "test_secret" }),
    createRazorpayOrder: async () => ({ id: `order_company_${++razorpay.orders}_${Date.now()}` }),
    verifyCheckoutSignature: () => true,
  };
});

import paymentsRoutes from "../index.js";
import { resolveBillingAccountId } from "../../../lib/credits/ledger.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("company Add funds — POST /payments/topup/order scope org", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;
  const runtimeDb = drizzle(runtime) as unknown as Database;
  const suffix = Math.random().toString(36).slice(2, 10);

  const adminId = randomUUID();
  const memberId = randomUUID();
  const companyOrgId = randomUUID();
  const personalOrgId = randomUUID();
  // 11 Nov: a solo analyst whose workspace org was never marked personal, and one who already has a pool from before.
  const soloId = randomUUID();
  const soloOrgId = randomUUID();
  const soloPooledOrgId = randomUUID();

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${adminId}, ${`topup_admin_${suffix}@test.local`}, 'Joshua Soans', ${`topup_admin_${suffix}`}),
      (${memberId}, ${`topup_member_${suffix}@test.local`}, 'Member', ${`topup_member_${suffix}`})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${soloId}, ${`topup_solo_${suffix}@test.local`}, 'Solo', ${`topup_solo_${suffix}`})`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal) VALUES
      (${companyOrgId}, ${`topup_company_${suffix}`}, 'Acme Research', 'team', false),
      (${personalOrgId}, ${`topup_personal_${suffix}`}, 'Solo workspace', 'individual', true),
      (${soloOrgId}, ${`topup_solo_org_${suffix}`}, ${`topup_solo_org_${suffix}`}, 'individual', false),
      (${soloPooledOrgId}, ${`topup_solo_pooled_${suffix}`}, 'My workspace', 'team', false)`;
    // A real company: two people in it.
    await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES
      (${companyOrgId}, ${adminId}, 'admin'), (${companyOrgId}, ${memberId}, 'member'),
      (${soloOrgId}, ${soloId}, 'admin'), (${soloPooledOrgId}, ${soloId}, 'admin')`;
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${soloId}, 'payg', 3), ('org', ${soloPooledOrgId}, 'org', 100)`;
    // The member already pays personally (they ran Moe before the company had a pool).
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${memberId}, 'payg', 20)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM payments WHERE user_id IN (${adminId}, ${memberId}, ${soloId})`;
    await migrator`DELETE FROM credit_ledger WHERE account_id IN
      (SELECT id FROM credit_accounts WHERE owner_id IN (${companyOrgId}, ${personalOrgId}, ${adminId}, ${memberId},
        ${soloId}, ${soloOrgId}, ${soloPooledOrgId}))`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN
      (${companyOrgId}, ${personalOrgId}, ${adminId}, ${memberId}, ${soloId}, ${soloOrgId}, ${soloPooledOrgId})`;
    await migrator`DELETE FROM org_memberships WHERE org_id IN (${companyOrgId}, ${soloOrgId}, ${soloPooledOrgId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${companyOrgId}, ${personalOrgId}, ${soloOrgId}, ${soloPooledOrgId})`;
    await migrator`DELETE FROM users WHERE id IN (${adminId}, ${memberId}, ${soloId})`;
    await migrator.end();
    await runtime.end();
  });

  function caller(id: string, orgId: string, role: "admin" | "member"): AuthUser {
    return {
      id,
      clerkUserId: `clerk_${id}`,
      email: `${id}@test.local`,
      displayName: null,
      activeOrgId: orgId,
      activeClerkOrgId: `clerk_${orgId}`,
      activeOrgRole: role,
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

  const companyAccounts = () =>
    migratorDb
      .select({
        id: creditAccounts.id,
        plan: creditAccounts.plan,
        balance: creditAccounts.balanceCredits,
      })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, companyOrgId)));

  it("a member can't add funds to the company's balance (403), and nothing is made", async () => {
    const fastify = await buildFastify(caller(memberId, companyOrgId, "member"));
    const res = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", currency: "USD", scope: "org" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "admin_required" });
    expect(await companyAccounts()).toHaveLength(0);
    await fastify.close();
  });

  it("a personal workspace has no company balance (404)", async () => {
    const fastify = await buildFastify(caller(adminId, personalOrgId, "admin"));
    const res = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", currency: "USD", scope: "org" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "no_organization" });
    await fastify.close();
  });

  // 11 Nov (staging): the fault. One person in a non-personal org was given a "company" balance beside their own.
  it("a solo analyst in a non-personal org can't make a company balance (404), and nothing is made", async () => {
    const fastify = await buildFastify(caller(soloId, soloOrgId, "admin"));
    const res = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", currency: "USD", scope: "org" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "no_organization" });
    const made = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, soloOrgId)));
    expect(made).toHaveLength(0);
    await fastify.close();
  });

  it("a pool that already exists can still be topped up (no one is locked out of their own balance)", async () => {
    const fastify = await buildFastify(caller(soloId, soloPooledOrgId, "admin"));
    const res = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", currency: "USD", scope: "org" },
    });
    expect(res.statusCode).toBe(200);
    await fastify.close();
  });

  it("the admin sets the company's balance up by adding funds; confirm reports the company's balance", async () => {
    const fastify = await buildFastify(caller(adminId, companyOrgId, "admin"));
    const res = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      // Asking for rupees changes nothing: this admin has never paid in INR, so the order is in dollars.
      payload: { pack: "small", currency: "INR", scope: "org" },
    });
    expect(res.statusCode).toBe(200);
    const order = res.json();
    expect(order).toMatchObject({ credits: 100, currency: "USD", amountMinor: 1000 });

    // Review S4: choosing a pack makes only a PENDING account. It is not the pool: a member who pays personally
    // keeps doing so, exactly as before, until money arrives.
    const [pool] = await companyAccounts();
    expect(pool).toMatchObject({ plan: "org_pending", balance: 0 });
    expect(
      await resolveBillingAccountId(migratorDb, { userId: memberId, orgId: companyOrgId })
    ).toEqual(expect.objectContaining({ ownerType: "user" }));
    const [paymentRow] = await migratorDb
      .select({ accountId: payments.accountId, userId: payments.userId, status: payments.status })
      .from(payments)
      .where(eq(payments.razorpayOrderId, order.orderId));
    expect(paymentRow).toEqual({ accountId: pool!.id, userId: adminId, status: "created" });

    // The admin has no personal account made for them on the way.
    const personal = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, adminId)));
    expect(personal).toHaveLength(0);

    const confirm = await fastify.inject({
      method: "POST",
      url: "/payments/topup/confirm",
      payload: {
        razorpay_order_id: order.orderId,
        razorpay_payment_id: `pay_${suffix}`,
        razorpay_signature: "sig",
      },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json()).toEqual({
      status: "granted",
      creditsAdded: 100,
      balance: 100,
      balanceUsd: 10,
    });
    const [after] = await companyAccounts();
    expect(after).toMatchObject({ plan: "org", balance: 100 });
    // Paid: now the company's members draw from the shared pool.
    expect(
      await resolveBillingAccountId(migratorDb, { userId: memberId, orgId: companyOrgId })
    ).toEqual(expect.objectContaining({ ownerType: "org", accountId: after!.id }));

    // A second purchase reuses the same pool.
    const again = await fastify.inject({
      method: "POST",
      url: "/payments/topup/order",
      payload: { pack: "small", currency: "USD", scope: "org" },
    });
    expect(again.statusCode).toBe(200);
    expect(await companyAccounts()).toHaveLength(1);
    await fastify.close();
  });
});

describe.runIf(RUN)(
  "Add funds currency: dollars, rupees only for a payer whose billing is Indian (backlog #23)",
  () => {
    const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    const runtime = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const migratorDb = drizzle(migrator) as unknown as Database;
    const runtimeDb = drizzle(runtime) as unknown as Database;
    const suffix = Math.random().toString(36).slice(2, 10);
    const indianId = randomUUID();
    const otherId = randomUUID();

    beforeAll(async () => {
      await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${indianId}, ${`cur_in_${suffix}@test.local`}, 'Paid in INR', ${`cur_in_${suffix}`}),
      (${otherId}, ${`cur_us_${suffix}@test.local`}, 'Never paid', ${`cur_us_${suffix}`})`;
      const [acct] =
        await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${indianId}, 'payg', 0) RETURNING id`;
      await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${otherId}, 'payg', 0)`;
      // An earlier top-up this payer settled in rupees: the one fact the code has that their billing is Indian.
      await migrator`INSERT INTO payments (user_id, account_id, kind, pack, credits, amount_minor, currency, status,
      razorpay_order_id) VALUES (${indianId}, ${acct!.id}, 'topup', 'small', 100, 90000, 'INR', 'paid',
      ${`order_cur_${suffix}`})`;
    });

    afterAll(async () => {
      await migrator`DELETE FROM payments WHERE user_id IN (${indianId}, ${otherId})`;
      await migrator`DELETE FROM credit_accounts WHERE owner_id IN (${indianId}, ${otherId})`;
      await migrator`DELETE FROM users WHERE id IN (${indianId}, ${otherId})`;
      await migrator.end();
      await runtime.end();
    });

    async function as(id: string): Promise<FastifyInstance> {
      const fastify = Fastify({ logger: false });
      fastify.decorate("db", runtimeDb as unknown as FastifyInstance["db"]);
      fastify.decorate("adminDb", migratorDb as unknown as FastifyInstance["adminDb"]);
      fastify.decorate("authenticate", async (request) => {
        request.authUser = {
          id,
          clerkUserId: `clerk_${id}`,
          email: `${id}@test.local`,
          displayName: null,
          activeOrgId: null,
          activeClerkOrgId: null,
          activeOrgRole: null,
        } as unknown as AuthUser;
      });
      await fastify.register(paymentsRoutes);
      return fastify;
    }

    it("a payer who never paid in rupees sees dollars and is charged in dollars, even when asking for INR", async () => {
      const fastify = await as(otherId);
      const packs = await fastify.inject({ method: "GET", url: "/payments/topup/packs" });
      expect(packs.json()).toMatchObject({ currency: "USD" });
      const order = await fastify.inject({
        method: "POST",
        url: "/payments/topup/order",
        payload: { pack: "small", currency: "INR" },
      });
      expect(order.statusCode).toBe(200);
      expect(order.json()).toMatchObject({ currency: "USD", amountMinor: 1000 });
      await fastify.close();
    });

    it("a payer who already paid in rupees sees the rupee price and gets an INR order", async () => {
      const fastify = await as(indianId);
      const packs = await fastify.inject({ method: "GET", url: "/payments/topup/packs" });
      // Money M3: the dialog shows dollars only; this line tells a rupee payer where the rupees are.
      expect(packs.json()).toMatchObject({
        currency: "INR",
        lines: { inr_checkout: "You'll pay in rupees in Razorpay's checkout." },
      });
      const order = await fastify.inject({
        method: "POST",
        url: "/payments/topup/order",
        payload: { pack: "small" },
      });
      expect(order.statusCode).toBe(200);
      expect(order.json()).toMatchObject({ currency: "INR", amountMinor: 90000 });
      await fastify.close();
    });
  }
);
