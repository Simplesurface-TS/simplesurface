/**
 * Audit-gap closure — `routes/admin/index.ts` wiring tests.
 *
 * Every privileged mutation route in index.ts was migrated from the
 * legacy in-handler `requireAdmin()` (no audit row) to the audited
 * `requirePlatformAdmin` preHandler. These tests prove, per route:
 *   - 401 when unauthenticated,
 *   - 403 + NO audit row for an authenticated non-admin,
 *   - on an admin caller, an `admin_audit_log` row with the right
 *     action / target / metadata is written.
 *
 * The audit row is emitted in the preHandler BEFORE the handler's
 * zod-validation runs, so each admin case sends a body that passes the
 * gate but reaches a clean terminal (400 invalid-body / 404 not-found)
 * without exercising a DB method the shared stub doesn't implement.
 * The sweep's delete/count semantics are covered separately in
 * `lib/__tests__/hard-delete-sweep.test.ts`.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminRoutes from "../index.js";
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
  await fastify.register(adminRoutes);
  return { fastify, audits };
}

const ADMIN: UserRow = { id: "u-admin", role: "admin", isAdmin: true };
const MEMBER: UserRow = { id: "u-member", role: "member", isAdmin: false };
const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

type Method = "POST" | "PATCH";

interface RouteCase {
  name: string;
  method: Method;
  url: string;
  payload: Record<string, unknown>;
  expectStatus: number;
  action: string;
  audit: Record<string, unknown>;
}

// Each case PASSES the admin gate (so the audit fires) but returns a
// clean terminal status without hitting a DB method the stub lacks.
const ROUTES: RouteCase[] = [
  {
    name: "PATCH /admin/users/:id/role",
    method: "PATCH",
    url: "/admin/users/u-target/role",
    payload: { role: "bogus" }, // invalid_role → 400 before the update()
    expectStatus: 400,
    action: "admin.users.role.update",
    audit: { targetType: "user", targetId: "u-target", metadata: { role: "bogus" } },
  },
  {
    name: "POST /admin/hard-delete-sweep",
    method: "POST",
    url: "/admin/hard-delete-sweep",
    payload: { olderThanDays: 0 }, // min(1) → 400 before runHardDeleteSweep
    expectStatus: 400,
    action: "admin.documents.hard_delete_sweep",
    audit: { metadata: { dryRun: false, olderThanDays: 0 } },
  },
  {
    name: "POST /admin/credits/org/provision",
    method: "POST",
    url: "/admin/credits/org/provision",
    payload: { orgId: ORG_ID, initialCredits: -1 }, // min(0) → 400 before provisionAccount
    expectStatus: 400,
    action: "admin.credits.org.provision",
    audit: { targetType: "org", targetId: ORG_ID, metadata: { initialCredits: -1 } },
  },
  {
    name: "POST /admin/credits/org/grant",
    method: "POST",
    url: "/admin/credits/org/grant",
    payload: { orgId: ORG_ID, credits: 100 }, // valid → account lookup [] → 404 org_account_not_found
    expectStatus: 404,
    action: "admin.credits.org.grant",
    audit: { targetType: "org", targetId: ORG_ID, metadata: { credits: 100 } },
  },
  {
    name: "POST /admin/credits/org/seat-cap",
    method: "POST",
    url: "/admin/credits/org/seat-cap",
    payload: { orgId: ORG_ID, userId: USER_ID, monthlyCap: -1 }, // min(0) → 400 before setSeatCap
    expectStatus: 400,
    action: "admin.credits.org.seat_cap",
    audit: { targetType: "org", targetId: ORG_ID, metadata: { userId: USER_ID, monthlyCap: -1 } },
  },
  {
    name: "POST /admin/credits/user/grant",
    method: "POST",
    url: "/admin/credits/user/grant",
    payload: { userId: USER_ID, credits: 50, reason: "paid-but-blocked remedy" }, // valid → users lookup [] → 404 user_not_found
    expectStatus: 404,
    action: "admin.credits.user.grant",
    audit: {
      targetType: "user",
      targetId: USER_ID,
      metadata: { credits: 50, reason: "paid-but-blocked remedy" },
    },
  },
];

describe("admin/index.ts — privileged routes are gated + audited", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/credits/org/grant",
      payload: { orgId: ORG_ID, credits: 1 },
    });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  for (const r of ROUTES) {
    it(`${r.name}: 403 + no audit row for a non-admin`, async () => {
      const { fastify, audits } = await buildFastify({
        seedUsers: [MEMBER],
        authUserId: MEMBER.id,
      });
      const res = await fastify.inject({ method: r.method, url: r.url, payload: r.payload });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "admin_required" });
      expect(audits).toHaveLength(0);
      await fastify.close();
    });

    it(`${r.name}: admin caller writes a ${r.action} audit row`, async () => {
      const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
      const res = await fastify.inject({ method: r.method, url: r.url, payload: r.payload });
      expect(res.statusCode).toBe(r.expectStatus);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: r.action,
        actorRole: "platform",
        actorUserId: ADMIN.id,
        ...r.audit,
      });
      await fastify.close();
    });
  }

  it("POST /admin/credits/user/grant: rejects userId+email both set, and neither set", async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });

    const both = await fastify.inject({
      method: "POST",
      url: "/admin/credits/user/grant",
      payload: { userId: USER_ID, email: "a@example.test", credits: 10, reason: "test" },
    });
    expect(both.statusCode).toBe(400);

    const neither = await fastify.inject({
      method: "POST",
      url: "/admin/credits/user/grant",
      payload: { credits: 10, reason: "test" },
    });
    expect(neither.statusCode).toBe(400);

    // Both are audited attempts (preHandler fires before body validation).
    expect(audits).toHaveLength(2);
    await fastify.close();
  });

  it("POST /admin/credits/user/grant: resolves the target by email when userId is omitted", async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/credits/user/grant",
      payload: { email: "support-target@example.test", credits: 25, reason: "goodwill credit" },
    });
    // users lookup stub returns [] regardless of shape → user_not_found,
    // same terminal as the userId variant above.
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "user_not_found" });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "admin.credits.user.grant",
      targetType: "user",
      targetId: "support-target@example.test",
      metadata: { credits: 25, reason: "goodwill credit" },
    });
    await fastify.close();
  });

  it("no longer registers the removed POST /admin/credits/provision-missing route", async () => {
    const { fastify } = await buildFastify({ seedUsers: [ADMIN], authUserId: ADMIN.id });
    const res = await fastify.inject({
      method: "POST",
      url: "/admin/credits/provision-missing",
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    await fastify.close();
  });
});
