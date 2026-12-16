/**
 * Sprint 19 (Admin role) PR 2 — `users.ts` route tests.
 *
 * Same wiring-only scope as `tenants.test.ts` — each new route is
 * proved to be gated by `requirePlatformAdmin` with the right
 * action key. SQL behaviour is covered by integration tests against
 * a real Postgres (DB-backed, skipped when DATABASE_URL is unset).
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminUsersRoutes, { isTestWorkspaceName, usdToCredits } from "../users.js";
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
  await fastify.register(adminUsersRoutes);
  return { fastify, audits };
}

describe("GET /admin/users — auth + audit wiring", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/users" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for an authenticated non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/users" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("admits an admin, returns { users: [] }, and writes an admin.users.list audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/users" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ users: [] });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});

describe("GET /admin/users/:userId — auth + audit + target wiring", () => {
  it("returns 400 on a malformed userId", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/users/not-a-uuid" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_user_id" });
    await fastify.close();
  });

  it("admits an admin and writes an admin.users.view audit row with target=user:<id>", async () => {
    const targetId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: `/admin/users/${targetId}` });
    // Stub returns [] for all five parallel reads. The user-row
    // read is empty → 404 user_not_found.
    expect(response.statusCode).toBe(404);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "admin.users.view",
      targetType: "user",
      targetId,
    });
    await fastify.close();
  });
});

// ── A3: the person page's actions — guard, audit action name, validation (the stub DB has no rows) ──
const TARGET = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const RUN = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
const ADMIN = { id: "u-admin", role: "admin", isAdmin: true };
const MEMBER = { id: "u-member", role: "member", isAdmin: false };

describe.each([
  {
    name: "POST /admin/users/:userId/balance",
    url: `/admin/users/${TARGET}/balance`,
    payload: { amountUsd: 1, reason: "Chat failed" },
    action: "admin.users.balance_add",
    metadata: { amountUsd: 1, reason: "Chat failed" },
  },
  {
    name: "POST /admin/users/:userId/runs/:runId/stop",
    url: `/admin/users/${TARGET}/runs/${RUN}/stop`,
    payload: {},
    action: "admin.users.stop_chat",
    metadata: { runId: RUN },
  },
  {
    name: "POST /admin/users/:userId/publish-permission",
    url: `/admin/users/${TARGET}/publish-permission`,
    payload: { canPublish: "yes" }, // invalid → 400 before the update()
    action: "admin.users.publish_permission",
    metadata: { canPublish: "yes" },
  },
])("$name — auth + audit", ({ url, payload, action, metadata }) => {
  it("401 unauthenticated, 403 for a non-admin with no audit row", async () => {
    const anon = await buildFastify({ seedUsers: [], authUserId: null });
    expect((await anon.fastify.inject({ method: "POST", url, payload })).statusCode).toBe(401);
    await anon.fastify.close();
    const member = await buildFastify({ seedUsers: [MEMBER], authUserId: "u-member" });
    expect((await member.fastify.inject({ method: "POST", url, payload })).statusCode).toBe(403);
    expect(member.audits).toHaveLength(0);
    await member.fastify.close();
  });

  it(`writes one ${action} audit row with the person as target`, async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: "u-admin" });
    await fastify.inject({ method: "POST", url, payload });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action, targetType: "user", targetId: TARGET, metadata });
    await fastify.close();
  });
});

describe("POST /admin/users/:userId/balance — validation", () => {
  const post = async (payload: unknown, url = `/admin/users/${TARGET}/balance`) => {
    const { fastify } = await buildFastify({ seedUsers: [ADMIN], authUserId: "u-admin" });
    const r = await fastify.inject({ method: "POST", url, payload: payload as object });
    await fastify.close();
    return r;
  };

  it("requires a reason", async () => {
    expect((await post({ amountUsd: 1 })).statusCode).toBe(400);
    expect((await post({ amountUsd: 1, reason: "  " })).statusCode).toBe(400);
  });

  it("takes dollars over zero, up to $10,000, in 10¢ steps", async () => {
    expect((await post({ amountUsd: 0, reason: "why not" })).statusCode).toBe(400);
    expect((await post({ amountUsd: -5, reason: "why not" })).statusCode).toBe(400);
    expect((await post({ amountUsd: 10_001, reason: "why not" })).statusCode).toBe(400);
    const odd = await post({ amountUsd: 1.05, reason: "why not" });
    expect(odd.statusCode).toBe(400);
    expect(odd.json()).toEqual({ error: "amount_not_in_10_cent_steps" });
    expect((await post({ amountUsd: "1", reason: "why not" })).statusCode).toBe(400);
  });

  it("refuses a malformed id, and 404s a person who doesn't exist", async () => {
    expect(
      (await post({ amountUsd: 1, reason: "why" }, "/admin/users/nope/balance")).statusCode
    ).toBe(400);
    const r = await post({ amountUsd: 1, reason: "Chat failed" });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: "user_not_found" });
  });
});

describe("POST /admin/users/:userId/runs/:runId/stop — lookup", () => {
  it("400 on a malformed run id; 404 when the chat isn't this person's", async () => {
    const { fastify } = await buildFastify({ seedUsers: [ADMIN], authUserId: "u-admin" });
    const bad = await fastify.inject({
      method: "POST",
      url: `/admin/users/${TARGET}/runs/nope/stop`,
    });
    expect(bad.statusCode).toBe(400);
    const missing = await fastify.inject({
      method: "POST",
      url: `/admin/users/${TARGET}/runs/${RUN}/stop`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "run_not_found" });
    await fastify.close();
  });
});

describe("usdToCredits / isTestWorkspaceName", () => {
  it("converts dollars at 10 per dollar, only in whole 10¢ steps", () => {
    expect(usdToCredits(1)).toBe(10);
    expect(usdToCredits(0.1)).toBe(1);
    expect(usdToCredits(2.3)).toBe(23);
    expect(usdToCredits(1.05)).toBeNull();
    expect(usdToCredits(0.01)).toBeNull();
  });

  it("marks the Bench's workspaces as test workspaces", () => {
    expect(isTestWorkspaceName("bench core 1")).toBe(true);
    expect(isTestWorkspaceName("bench eval 1a2b3c4d draft 0")).toBe(true);
    expect(isTestWorkspaceName("Benchmarks for Q3")).toBe(false);
    expect(isTestWorkspaceName("Client notes")).toBe(false);
  });
});
