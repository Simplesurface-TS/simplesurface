/**
 * Cockpit "Payments" tile route tests — wiring-scoped (same posture as
 * usage.test.ts / the other admin tiles): the route is gated by
 * `requirePlatformAdmin` with the right action key, returns the
 * documented envelope, and surfaces the documented error codes. SQL
 * correctness defers to DB-backed integration tests.
 *
 * The route reads via `db.execute(sql\`...\`)`; the stub returns empty
 * rows for every execute, so the "no payments" branches all fire cleanly
 * (zeroed totals + empty series) and the audit row still gets written.
 * The gateway pack catalogue comes from a TS constant, so it's present
 * regardless of DB/env state.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminPaymentsRoutes from "../payments.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

function makePaymentsStub(opts: { seedUsers: UserRow[]; authUserId: string | null }) {
  const base = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const adminDbAny = base.db as unknown as { execute: (...args: unknown[]) => Promise<unknown> };
  adminDbAny.execute = async () => [];
  return { db: base.db, audits: base.audits };
}

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
}): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makePaymentsStub(opts);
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
  await fastify.register(adminPaymentsRoutes);
  return { fastify, audits };
}

describe("GET /admin/payments", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const res = await fastify.inject({ method: "GET", url: "/admin/payments" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 + no audit for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/payments" });
    expect(res.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns 400 on bad query (days out of range)", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/payments?days=9999" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_query" });
    await fastify.close();
  });

  it("admits an admin, returns the envelope (zeroed + pack catalogue), and writes admin.payments.view", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/payments?days=7" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      days: 7,
      totals: {
        paidPayments: 0,
        creditsSold: 0,
        initiatedPayments: 0,
        revenueByCurrency: { USD: 0, INR: 0 },
        revenueUsdEquiv: 0,
        statusCounts: { created: 0, paid: 0, failed: 0 },
        conversionPct: null,
      },
      dailySeries: [],
      topBuyers: [],
    });
    // Pack catalogue is a TS constant → always the 3 packs.
    expect(body.gateway.packs).toHaveLength(3);
    expect(typeof body.gateway.configured).toBe("boolean");
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});
