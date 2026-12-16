/**
 * GET /admin/billing/user (Sprint M5 / $-3) — read-only per-user billing
 * lookup wiring tests, mirroring index.test.ts's audit-gap-closure shape:
 * 401 unauthenticated, 403 + no audit for a non-admin, and an admin
 * caller reaching a clean terminal (400 invalid-query / 404 not-found)
 * without needing the shared stub to support the full multi-table read.
 * Full DB-integration coverage (a real account + live bundle grants +
 * ledger rows) lives in the credits DB-integration suites
 * (bundle-grants.test.ts).
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminBillingRoutes from "../billing.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
}): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", db);
  fastify.decorate("authenticate", async (request, reply) => {
    if (!opts.authUserId) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }
    request.authUser = {
      id: opts.authUserId,
      clerkUserId: `clerk_${opts.authUserId}`,
      email: `${opts.authUserId}@example.test`,
      displayName: `User ${opts.authUserId}`,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(adminBillingRoutes);
  return { fastify, audits };
}

const ADMIN: UserRow = { id: "u-admin", role: "admin", isAdmin: true };
const MEMBER: UserRow = { id: "u-member", role: "member", isAdmin: false };

describe("GET /admin/billing/user", () => {
  it("401s when unauthenticated", async () => {
    const { fastify } = await buildFastify({ seedUsers: [ADMIN], authUserId: null });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/billing/user?email=customer@example.com",
    });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("403s a non-admin caller and writes NO audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [ADMIN, MEMBER],
      authUserId: MEMBER.id,
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/billing/user?email=customer@example.com",
    });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("400s when neither userId nor email is provided (the route's own zod .refine, not the gate)", async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
    const response = await fastify.inject({ method: "GET", url: "/admin/billing/user" });
    // requirePlatformAdmin's getTarget just returns null (target columns
    // NULL on the audit row) — it does not block the request; the admin
    // check passing means the audit fires regardless of what the
    // handler's own validation later decides.
    expect(response.statusCode).toBe(400);
    expect(audits).toHaveLength(1);
    await fastify.close();
  });

  it("an admin caller reaches user_not_found for an unseeded email (audit row written)", async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/billing/user?email=nobody@example.com",
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "user_not_found" });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "admin.billing.user.view" });
    await fastify.close();
  });

  it("rejects a query providing BOTH userId and email (400 before any DB read)", async () => {
    const { fastify } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
    const response = await fastify.inject({
      method: "GET",
      url: `/admin/billing/user?email=a@example.com&userId=${"1".repeat(8)}-1111-4111-8111-111111111111`,
    });
    expect(response.statusCode).toBe(400);
    await fastify.close();
  });
});
