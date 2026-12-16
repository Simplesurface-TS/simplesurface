/**
 * Sprint 19 (Admin role) PR 1 — `requirePlatformAdmin` preHandler
 * tests.
 *
 * Contract:
 *   1. No `request.authUser` → 401 unauthorized. (Belt-and-braces
 *      against a route forgetting to wire `fastify.authenticate`
 *      onRequest.)
 *   2. Authenticated but non-admin → 403 admin_required (same
 *      shape as `lib/authz.ts:requireAdmin` so frontend branches
 *      keep working).
 *   3. Authenticated admin → preHandler completes, an audit row
 *      is written via `adminAudit`. Verified by checking the
 *      adminDb insert receiver.
 *   4. `getTarget` / `getMetadata` options feed through to the
 *      audit row.
 *
 * Unit-scoped: real Fastify instance with `fastify.inject`, but
 * `adminDb` is a stub that captures every insert + select.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../require-platform-admin.js";

interface UserRow {
  id: string;
  role: string | null;
  isAdmin: boolean | null;
}

/**
 * Stub of the drizzle handle the preHandler + audit helper touch.
 * The preHandler issues exactly one `select(...).from(users).where(eq(users.id, authUserId)).limit(1)`;
 * the audit helper issues exactly one `insert(adminAuditLog).values(...)`.
 *
 * Because every test invokes the preHandler with a single
 * `authUserId`, the stub doesn't need to parse the `where`
 * condition — it just returns the seed row keyed by id, or nothing
 * if no such row was seeded. This keeps the stub independent of
 * drizzle's internal SQL chunk representation.
 */
function makeAdminDbStub(seedUsers: UserRow[], expectedSelectId: string | null) {
  const byId = new Map<string, UserRow>(seedUsers.map((u) => [u.id, u]));
  const audits: Array<Record<string, unknown>> = [];

  const db = {
    select() {
      const chain = {
        from() {
          return chain;
        },
        where() {
          return chain;
        },
        async limit() {
          if (!expectedSelectId) return [];
          const row = byId.get(expectedSelectId);
          return row ? [{ role: row.role, isAdmin: row.isAdmin }] : [];
        },
      };
      return chain;
    },
    insert() {
      return {
        async values(values: Record<string, unknown>) {
          audits.push(values);
        },
      };
    },
  };

  return { db, audits };
}

/**
 * Builds a Fastify instance, decorates `adminDb`, and mounts a
 * single `/admin/test` route guarded by `requirePlatformAdmin`.
 * The `onRequest` hook seeds `request.authUser` so we don't need a
 * full Clerk mock — the preHandler only reads `request.authUser.id`.
 */
async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
  routeOpts?: Parameters<typeof requirePlatformAdmin>[1];
}): Promise<{
  fastify: FastifyInstance;
  audits: Array<Record<string, unknown>>;
}> {
  const { db, audits } = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);

  fastify.addHook("onRequest", async (request) => {
    if (opts.authUserId) {
      request.authUser = {
        id: opts.authUserId,
        clerkUserId: `clerk_${opts.authUserId}`,
        email: `${opts.authUserId}@example.test`,
        displayName: `User ${opts.authUserId}`,
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    }
  });

  fastify.route({
    method: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
    url: "/admin/test",
    preHandler: requirePlatformAdmin(fastify, opts.routeOpts ?? { action: "admin.test.action" }),
    handler: async () => ({ ok: true }),
  });

  return { fastify, audits };
}

describe("requirePlatformAdmin — auth gate", () => {
  it("returns 401 when request.authUser is not populated", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [],
      authUserId: null,
    });

    const response = await fastify.inject({ method: "GET", url: "/admin/test" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });

    await fastify.close();
  });

  it("returns 403 admin_required when the caller's users row is non-admin", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-non-admin", role: "member", isAdmin: false }],
      authUserId: "u-non-admin",
    });

    const response = await fastify.inject({ method: "GET", url: "/admin/test" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "admin_required" });
    expect(audits).toHaveLength(0);

    await fastify.close();
  });

  it("returns 403 admin_required when no users row exists at all", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [],
      authUserId: "u-ghost",
    });

    const response = await fastify.inject({ method: "GET", url: "/admin/test" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "admin_required" });

    await fastify.close();
  });
});

describe("requirePlatformAdmin — admin success path", () => {
  it("admits role='admin' users and writes an audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-legacy-admin", role: "admin", isAdmin: false }],
      authUserId: "u-legacy-admin",
    });

    const response = await fastify.inject({ method: "POST", url: "/admin/test" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true });

    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorUserId: "u-legacy-admin",
      actorRole: "platform",
      action: "admin.test.action",
      targetType: null,
      targetId: null,
    });

    await fastify.close();
  });

  it("admits is_admin=true users (new signal) and writes an audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-new-admin", role: "member", isAdmin: true }],
      authUserId: "u-new-admin",
    });

    const response = await fastify.inject({ method: "POST", url: "/admin/test" });
    expect(response.statusCode).toBe(200);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: "u-new-admin", actorRole: "platform" });

    await fastify.close();
  });
});

describe("requirePlatformAdmin — target + metadata wiring", () => {
  it("threads getTarget / getMetadata output into the audit row", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
      routeOpts: {
        action: "admin.user.update",
        getTarget: () => ({ type: "user", id: "target-user-1" }),
        getMetadata: () => ({ source: "test", limit: 25 }),
      },
    });

    const response = await fastify.inject({ method: "POST", url: "/admin/test" });
    expect(response.statusCode).toBe(200);

    expect(audits[0]).toMatchObject({
      action: "admin.user.update",
      targetType: "user",
      targetId: "target-user-1",
      metadata: { source: "test", limit: 25 },
    });

    await fastify.close();
  });
});

describe("requirePlatformAdmin — audit changes, not views", () => {
  const admin = [{ id: "u-admin", role: "admin", isAdmin: true }];

  it("writes no audit row for a plain GET", async () => {
    const { fastify, audits } = await buildFastify({ seedUsers: admin, authUserId: "u-admin" });
    const response = await fastify.inject({ method: "GET", url: "/admin/test" });
    expect(response.statusCode).toBe(200);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it.each(["POST", "PATCH", "DELETE"] as const)("writes one audit row for %s", async (method) => {
    const { fastify, audits } = await buildFastify({ seedUsers: admin, authUserId: "u-admin" });
    const response = await fastify.inject({ method, url: "/admin/test" });
    expect(response.statusCode).toBe(200);
    expect(audits).toHaveLength(1);
    await fastify.close();
  });

  it("writes one audit row for a GET on the sensitive-read list", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: admin,
      authUserId: "u-admin",
      routeOpts: { action: "admin.users.view" },
    });
    await fastify.inject({ method: "GET", url: "/admin/test" });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "admin.users.view" });
    await fastify.close();
  });

  // LEG1: the Privacy Policy says every staff read of a turn record is recorded.
  it.each(["admin.moe_bench.turn_box.view", "admin.moe_bench.turn_box.list"])(
    "writes one audit row for a GET of a turn record (%s)",
    async (action) => {
      const { fastify, audits } = await buildFastify({
        seedUsers: admin,
        authUserId: "u-admin",
        routeOpts: { action },
      });
      await fastify.inject({ method: "GET", url: "/admin/test" });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ action });
      await fastify.close();
    }
  );
});
