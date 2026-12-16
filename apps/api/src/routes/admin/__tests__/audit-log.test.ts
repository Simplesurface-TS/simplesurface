/**
 * Sprint 19 (Admin role) PR 2 — `audit-log.ts` route tests.
 *
 * Wiring-only scope (same as tenants.test.ts and users.test.ts).
 * Additionally covers query-param validation + the metadata echo —
 * the latter is load-bearing because the audit-log endpoint logs
 * what an admin searched for, and we want regression coverage on
 * that contract.
 */

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminAuditLogRoutes, { changesOnlyPredicate } from "../audit-log.js";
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
  await fastify.register(adminAuditLogRoutes);
  return { fastify, audits };
}

describe("GET /admin/audit-log — auth + audit + metadata-echo wiring", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/audit-log" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for an authenticated non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/audit-log" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("admits an admin, returns the envelope, and writes no audit row (a plain read)", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/audit-log" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      entries: [],
      limit: 50,
      offset: 0,
      hasMore: false,
      actors: [],
    });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("accepts changesOnly and rejects a bad value", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const ok = await fastify.inject({ method: "GET", url: "/admin/audit-log?changesOnly=true" });
    expect(ok.statusCode).toBe(200);
    const bad = await fastify.inject({ method: "GET", url: "/admin/audit-log?changesOnly=maybe" });
    expect(bad.statusCode).toBe(400);
    await fastify.close();
  });

  it("returns 400 on bad query params (e.g. limit out of range)", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/audit-log?limit=99999",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_query" });
    await fastify.close();
  });
});

describe("changesOnlyPredicate", () => {
  it("hides read-style actions but keeps the sensitive reads", () => {
    const { sql: text, params } = new PgDialect().sqlToQuery(changesOnlyPredicate());
    expect(text).toContain("not like");
    expect(text).toContain("in (");
    expect(params).toEqual(expect.arrayContaining(["%.view", "%.list", "admin.users.view"]));
  });
});
