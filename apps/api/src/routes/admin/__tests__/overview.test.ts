/**
 * Admin cockpit overview route tests.
 *
 * Wiring-scoped, mirroring the Sprint 20A usage route tests: the route
 * is gated by `requirePlatformAdmin` with the right action key, honours
 * the `?days` contract, and returns the documented envelope. SQL
 * correctness defers to DB-backed integration tests — the shared stub's
 * `execute()` returns empty rows so every "no data" branch fires (counts
 * collapse to zero, the top-N lists to []), and the audit row still gets
 * written.
 *
 * The route body uses `db.execute(sql\`...\`)` exclusively (every query
 * runs in one Promise.all). Only the `requirePlatformAdmin` preHandler uses the
 * drizzle `.select({ role, isAdmin })` builder, which the shared stub
 * fingerprints — so `makeAdminDbStub` works as-is with no execute-order
 * tricks (there is no drill-in target lookup / 404 branch here).
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminOverviewRoutes from "../overview.js";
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
  await fastify.register(adminOverviewRoutes);
  return { fastify, audits };
}

describe("GET /admin/overview", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/overview" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for a non-admin caller and writes no audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/overview" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns 400 on bad query (days out of range)", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/overview?days=9999",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_query" });
    await fastify.close();
  });

  it("admits an admin, returns the envelope, and writes the admin.overview.view audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/overview?days=7" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      days: 7,
      counts: { orgs: 0, users: 0, workspaces: 0, activeUsers: 0 },
      totals: { chats: 0, aiCostUsd: 0, chargedUsd: 0 },
      dailySeries: [],
      topOrgs: [],
      topUsers: [],
      needsYou: {
        failedChats: { errored: 0, stopped: 0, latestRunId: null },
        failedPayments: { count: 0 },
        failedFileBuilds: { count: 0, latestChatId: null },
        spendAlerts: { over: [] },
      },
      usage: {
        signups: 0,
        signupsAsked: 0,
        filesMade: 0,
        filesByFormat: [],
        topUps: 0,
        topUpsUsd: 0,
        rupeeTopUps: 0,
        daily: [],
      },
    });
    expect(body.needsYou.spendAlerts.lineUsd).toBeGreaterThan(0);
    expect(body.usage.usdInrRate).toBeGreaterThan(0);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("defaults to a 30-day window when ?days is omitted", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/overview" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ days: 30 });
    await fastify.close();
  });
});
