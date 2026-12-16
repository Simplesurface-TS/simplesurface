/**
 * Sprint 19 (Admin role) PR 1 — GET /admin/me route tests.
 *
 * The frontend's admin gate hangs off the status code AND body
 * shape of this endpoint:
 *   - 200 with `{ isAdmin: true, userId, email, name }` → render
 *     the admin shell.
 *   - 403 `{ error: "admin_required" }` → redirect to /dashboard.
 *   - 401 `{ error: "unauthorized" }` → middleware would have
 *     already redirected to /sign-in; covered here for
 *     belt-and-braces.
 *
 * Unit-scoped: real Fastify, real route registration, stubbed
 * adminDb + stubbed `fastify.authenticate` decoration (same harness
 * shape as `require-platform-admin.test.ts`).
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminMeRoutes from "../me.js";

interface UserRow {
  id: string;
  role: string | null;
  isAdmin: boolean | null;
}

function makeAdminDbStub(seedUsers: UserRow[], expectedSelectId: string | null) {
  const byId = new Map<string, UserRow>(seedUsers.map((u) => [u.id, u]));
  const audits: Array<Record<string, unknown>> = [];

  return {
    db: {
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
    },
    audits,
  };
}

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
  authUserEmail?: string;
  authUserDisplayName?: string | null;
}): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
  // Provide an `authenticate` decoration that seeds request.authUser
  // (or 401s) — mirrors clerk-auth's contract without the JWT path.
  fastify.decorate("authenticate", async (request, reply) => {
    if (!opts.authUserId) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }
    request.authUser = {
      id: opts.authUserId,
      clerkUserId: `clerk_${opts.authUserId}`,
      email: opts.authUserEmail ?? `${opts.authUserId}@example.test`,
      displayName: opts.authUserDisplayName ?? `User ${opts.authUserId}`,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });

  await fastify.register(adminMeRoutes);
  return { fastify, audits };
}

describe("GET /admin/me", () => {
  it("returns 401 when no authenticated user is present", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/me" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    await fastify.close();
  });

  it("returns 403 admin_required for an authenticated non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });

    const response = await fastify.inject({ method: "GET", url: "/admin/me" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "admin_required" });
    expect(audits).toHaveLength(0);

    await fastify.close();
  });

  it("returns 200 with isAdmin=true and the caller's identity for an admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
      authUserEmail: "joshua@simplesurface.test",
      authUserDisplayName: "Joshua",
    });

    const response = await fastify.inject({ method: "GET", url: "/admin/me" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      isAdmin: true,
      userId: "u-admin",
      email: "joshua@simplesurface.test",
      name: "Joshua",
    });

    expect(audits).toHaveLength(0);

    await fastify.close();
  });
});
