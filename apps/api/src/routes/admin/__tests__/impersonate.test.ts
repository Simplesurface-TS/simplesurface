/**
 * Sprint 19 (Admin role) PR 3 — impersonation route tests.
 *
 * The impersonation surface has three routes:
 *   POST /admin/impersonate/:userId/start
 *   POST /admin/impersonate/stop
 *   GET  /admin/impersonate/current
 *
 * Wiring-scoped tests (same shape as tenants/users/audit-log
 * tests): each route is gated by `requirePlatformAdmin` with the
 * right action key, returns the documented envelope shape, and
 * surfaces the documented error codes.
 *
 * The auth plugin's `x-impersonate-token` binding + write-block
 * are covered by their own tests in
 * `apps/api/src/plugins/__tests__/clerk-auth-impersonation.test.ts`.
 */

import { describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminImpersonateRoutes from "../impersonate.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

/**
 * Extended adminDb stub for impersonation: on top of the auth-check
 * + audit-insert surface from `_stub.ts`, we need to satisfy:
 *   - select(target user)        — returns one row when seeded
 *   - select(active session)     — returns the seeded session row
 *   - insert(impersonation row)  — captured + a synthetic row returned
 *   - update(impersonation row)  — captured
 *
 * We layer those on top of `makeAdminDbStub` by post-processing the
 * stub's select() method via a small wrapper.
 */
function makeImpersonationStub(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
  /** Target user row returned by `select({...}).from(users).where(eq(users.id, X)).limit(1)`. */
  targetUser?: { id: string; email: string; name: string };
  /** Pre-existing active session for the admin (triggers the 409 path on start). */
  existingActiveSession?: {
    id: string;
    token: string;
    startedAt: Date;
    expiresAt: Date;
    target: { id: string; email: string; name: string };
  };
}) {
  const base = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const updates: Array<Record<string, unknown>> = [];
  const inserts: Array<Record<string, unknown>> = [];

  // The base stub's `.select()` returns either the auth-check shape
  // (admin row) or empty for everything else. For impersonation we
  // want specific extra branches:
  //   - target-user lookup: `select({ id, email, name }).from(users).where(...).limit(1)`
  //   - active-session lookup: `.from(adminImpersonationSessions)...`
  //
  // We discriminate on the select shape's keys.
  const adminDbAny = base.db as unknown as {
    select: (shape: unknown) => Record<string, unknown>;
    insert: () => unknown;
    execute: () => Promise<unknown>;
  };
  const originalSelect = adminDbAny.select.bind(adminDbAny);

  adminDbAny.select = (shape: unknown) => {
    const keys =
      shape && typeof shape === "object" ? Object.keys(shape as Record<string, unknown>) : [];

    // Target-user lookup shape (used in `start` to fetch target).
    const isTargetUserShape =
      keys.length === 3 && keys.includes("id") && keys.includes("email") && keys.includes("name");
    if (isTargetUserShape) {
      const target = opts.targetUser;
      const limitChain = {
        from() {
          return limitChain;
        },
        where() {
          return limitChain;
        },
        async limit() {
          return target ? [target] : [];
        },
      };
      return limitChain;
    }

    // Active-session lookup shape — `findActiveSessionForAdmin`
    // selects { id, token, startedAt, expiresAt, targetId, targetEmail, targetName }.
    const isActiveSessionShape =
      keys.includes("token") && keys.includes("expiresAt") && keys.includes("targetId");
    if (isActiveSessionShape) {
      const session = opts.existingActiveSession;
      const chain = {
        from() {
          return chain;
        },
        innerJoin() {
          return chain;
        },
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        async limit() {
          if (!session) return [];
          return [
            {
              id: session.id,
              token: session.token,
              startedAt: session.startedAt,
              expiresAt: session.expiresAt,
              targetId: session.target.id,
              targetEmail: session.target.email,
              targetName: session.target.name,
            },
          ];
        },
      };
      return chain;
    }

    // Fall through to base behaviour (auth-check + everything else).
    return originalSelect(shape);
  };

  // Insert: two callers hit this path:
  //   1. The audit helper:        `await db.insert(t).values(v);`
  //      → push v to `audits`, resolve.
  //   2. The impersonation route: `await db.insert(t).values(v).returning(...)`
  //      → push v to `inserts`, return a synthetic row.
  //
  // We make the `.values(v)` return value BOTH thenable (for case 1)
  // AND chainable into `.returning()` (for case 2). The discriminator
  // is whether `.returning()` is ever called.
  adminDbAny.insert = () => {
    return {
      values(v: Record<string, unknown>) {
        // Audit-shaped insert? Detect by the presence of `action` —
        // it's the only column on admin_audit_log that the route
        // doesn't share with the impersonation row.
        const isAudit = "action" in v && "actorUserId" in v;
        const chain = {
          async returning() {
            inserts.push(v);
            return [
              {
                id: "session-test-id",
                startedAt: v.startedAt as Date,
                expiresAt: v.expiresAt as Date,
              },
            ];
          },
          // Thenable — `await chain` resolves here. Audit path
          // doesn't call `.returning()`, so this is its sink.
          then(onFulfilled: (value: unknown) => unknown) {
            if (isAudit) base.audits.push(v);
            else inserts.push(v);
            return Promise.resolve(undefined).then(onFulfilled);
          },
        };
        return chain;
      },
    };
  };

  // Update: route's POST stop calls `.update(...).set(...).where(...)`.
  // The base stub doesn't implement update; add it here.
  (
    adminDbAny as unknown as {
      update: () => unknown;
    }
  ).update = () => ({
    set(values: Record<string, unknown>) {
      return {
        async where() {
          updates.push(values);
        },
      };
    },
  });

  return { db: base.db, audits: base.audits, inserts, updates };
}

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
  targetUser?: { id: string; email: string; name: string };
  existingActiveSession?: {
    id: string;
    token: string;
    startedAt: Date;
    expiresAt: Date;
    target: { id: string; email: string; name: string };
  };
}): Promise<{
  fastify: FastifyInstance;
  audits: Array<Record<string, unknown>>;
  inserts: Array<Record<string, unknown>>;
  updates: Array<Record<string, unknown>>;
}> {
  const { db, audits, inserts, updates } = makeImpersonationStub(opts);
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
  await fastify.register(adminImpersonateRoutes);
  return { fastify, audits, inserts, updates };
}

describe("POST /admin/impersonate/:userId/start", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/00000000-0000-0000-0000-000000000001/start",
    });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/00000000-0000-0000-0000-000000000001/start",
    });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns 400 on a malformed userId", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/not-a-uuid/start",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_user_id" });
    await fastify.close();
  });

  it("returns 400 cannot_impersonate_self when target == admin", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const { fastify } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/impersonate/${adminUuid}/start`,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "cannot_impersonate_self" });
    await fastify.close();
  });

  it("returns 404 target_user_not_found when target users row is missing", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const targetUuid = "22222222-2222-2222-2222-222222222222";
    const { fastify } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
      // No targetUser provided → stub returns [] for the lookup.
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/impersonate/${targetUuid}/start`,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "target_user_not_found" });
    await fastify.close();
  });

  it("returns 409 when admin already has an active session", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const targetUuid = "22222222-2222-2222-2222-222222222222";
    const existing = {
      id: "existing-session-id",
      token: "existing-token",
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      target: { id: "33333333-3333-3333-3333-333333333333", email: "x@y.test", name: "X" },
    };
    const { fastify } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
      targetUser: { id: targetUuid, email: "t@y.test", name: "T" },
      existingActiveSession: existing,
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/impersonate/${targetUuid}/start`,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: "impersonation_already_active",
      session: { id: existing.id },
    });
    await fastify.close();
  });

  it("admits an admin, inserts a session, and writes admin.impersonate.start audit row", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const targetUuid = "22222222-2222-2222-2222-222222222222";
    const { fastify, audits, inserts } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
      targetUser: { id: targetUuid, email: "t@y.test", name: "T" },
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/impersonate/${targetUuid}/start`,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.session).toMatchObject({
      id: "session-test-id",
      target: { id: targetUuid },
    });
    // Token is 64-char hex (32 bytes hex-encoded).
    expect(body.session.token).toMatch(/^[a-f0-9]{64}$/);

    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "admin.impersonate.start",
      actorRole: "platform",
      targetType: "user",
      targetId: targetUuid,
    });

    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      impersonatorUserId: adminUuid,
      targetUserId: targetUuid,
    });

    await fastify.close();
  });
});

describe("POST /admin/impersonate/stop", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/stop",
    });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/stop",
    });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns { stopped: false } when admin has no active session (still audited)", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const { fastify, audits, updates } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/stop",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ stopped: false });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "admin.impersonate.stop" });
    expect(updates).toHaveLength(0);
    await fastify.close();
  });

  it("returns { stopped: true } and updates stoppedAt when an active session exists", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const existing = {
      id: "existing-session-id",
      token: "existing-token",
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      target: { id: "33333333-3333-3333-3333-333333333333", email: "x@y.test", name: "X" },
    };
    const { fastify, audits, updates } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
      existingActiveSession: existing,
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/impersonate/stop",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ stopped: true, sessionId: existing.id });
    expect(audits).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toHaveProperty("stoppedAt");
    await fastify.close();
  });
});

describe("GET /admin/impersonate/current", () => {
  it("returns { session: null } for an admin with no active session", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/impersonate/current",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ session: null });
    // 2026-09-02: this probe is deliberately NOT audited. Every admin
    // shell polls it on boot, so auditing it buried the mutation rows
    // (start / stop / billing / erasure) under a heartbeat.
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("returns the active session when one exists", async () => {
    const adminUuid = "11111111-1111-1111-1111-111111111111";
    const existing = {
      id: "existing-session-id",
      token: "existing-token",
      startedAt: new Date("2026-05-18T00:00:00Z"),
      expiresAt: new Date("2026-05-18T00:15:00Z"),
      target: { id: "33333333-3333-3333-3333-333333333333", email: "x@y.test", name: "X" },
    };
    const { fastify } = await buildFastify({
      seedUsers: [{ id: adminUuid, role: "admin", isAdmin: true }],
      authUserId: adminUuid,
      existingActiveSession: existing,
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/impersonate/current",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      session: {
        id: existing.id,
        token: existing.token,
        target: { id: existing.target.id, email: existing.target.email },
      },
    });
    await fastify.close();
  });

  it("returns a neutral no-session shape for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({
      method: "GET",
      url: "/admin/impersonate/current",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ session: null });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });
});

// Suppress unused warning — vi is imported in case future tests
// need it without re-importing.
void vi;
