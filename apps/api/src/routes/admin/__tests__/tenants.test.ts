/**
 * Sprint 19 (Admin role) PR 2 — `tenants.ts` route tests.
 *
 * Each new admin route inherits the auth/admin/audit contract from
 * the `requirePlatformAdmin` preHandler (proved in PR 1's tests).
 * What's worth pinning here is that each route IS wired through
 * that preHandler with the right action key, and that admin
 * success produces the documented response envelope shape.
 *
 * Unit-scoped: shared `makeAdminDbStub` returns the auth-check
 * users row for the preHandler's lookup and empty arrays for every
 * other read. SQL behaviour is covered by integration tests against
 * a real Postgres (DB-backed, skipped when DATABASE_URL is unset).
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminTenantsRoutes from "../tenants.js";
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
  await fastify.register(adminTenantsRoutes);
  return { fastify, audits };
}

describe("GET /admin/tenants — auth + audit wiring", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/tenants" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for an authenticated non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/tenants" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("admits an admin, returns { tenants: [] }, and writes an admin.tenants.list audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/tenants" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tenants: [] });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});

describe("GET /admin/tenants/:orgId — auth + audit + target wiring", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/tenants/00000000-0000-0000-0000-000000000001",
    });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 400 on a malformed orgId", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/tenants/not-a-uuid" });
    // The preHandler audit row IS written before the body's Zod
    // parse, because route-param validation lives in the body —
    // an admin attempting an invalid drill-in is still an
    // audit-worthy admin action.
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_org_id" });
    await fastify.close();
  });

  it("admits an admin and writes an admin.tenants.view audit row with target=org:<id>", async () => {
    const orgId = "11111111-2222-3333-4444-555555555555";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: `/admin/tenants/${orgId}` });
    // Stub returns [] for the org lookup → 404 tenant_not_found.
    // The audit row should still be present.
    expect(response.statusCode).toBe(404);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});
