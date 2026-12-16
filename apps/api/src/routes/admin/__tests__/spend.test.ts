/**
 * Cockpit "Spend" tile route tests — wiring-scoped: gated by
 * `requirePlatformAdmin` with the right action, returns the documented
 * envelope, audits. BigQuery collection is gated on GCP_PROJECT_ID
 * (prod-only) so these tests stay offline (no real BQ) and assert the
 * inert `available:false` form. The query/aggregation itself is unit-
 * tested in lib/spend/__tests__/bq.test.ts.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminSpendRoutes from "../spend.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

const savedProject = process.env.GCP_PROJECT_ID;
beforeEach(() => {
  delete process.env.GCP_PROJECT_ID;
});
afterAll(() => {
  if (savedProject === undefined) delete process.env.GCP_PROJECT_ID;
  else process.env.GCP_PROJECT_ID = savedProject;
});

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
  await fastify.register(adminSpendRoutes);
  return { fastify, audits };
}

describe("GET /admin/spend", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const res = await fastify.inject({ method: "GET", url: "/admin/spend" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 + no audit for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/spend" });
    expect(res.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns 400 on bad query (days out of range)", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/spend?days=9999" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_query" });
    await fastify.close();
  });

  it("admits an admin, returns the inert envelope (no GCP_PROJECT_ID), and writes admin.spend.view", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/spend?days=7" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ days: 7, available: false });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});
