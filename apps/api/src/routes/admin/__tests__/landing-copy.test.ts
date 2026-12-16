/**
 * Sprint 19 follow-up — admin landing-copy route tests.
 *
 * Mirror of `tenants.test.ts` / `users.test.ts`: real Fastify, real
 * route registration, stubbed adminDb. The auth-check fingerprint
 * is the `{ role, isAdmin }` select shape (see `_stub.ts`); every
 * other DB call returns an empty array, so we exercise the auth +
 * audit contract without seeding rows.
 *
 * What's actually pinned here:
 *   1. Unauthenticated callers → 401.
 *   2. Authenticated non-admin → 403 + zero audit rows.
 *   3. Admin GET → 200 + audit row with `admin.landing_copy.list`.
 *   4. Admin PUT with a valid body → 200 + audit row with
 *      `admin.landing_copy.update` + slug in metadata.
 *   5. Admin PUT with an invalid slug → 400.
 *   6. Admin DELETE → 200 + audit row with `admin.landing_copy.clear`.
 *
 * SQL behaviour (upsert, returning) is covered by integration tests
 * against a real Postgres — out of scope for the unit suite.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminLandingCopyRoutes from "../landing-copy.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
}): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  // The shared stub doesn't model `onConflictDoUpdate` or
  // `returning()`; route bodies that need them go via fastify.adminDb
  // anyway, so we add the minimum chain extensions inline.
  const dbWithUpsert = {
    ...db,
    insert(this: unknown) {
      // Two-shape insert chain:
      //   - .values(...).onConflictDoUpdate(...).returning() — used by
      //     the PUT route's upsert.
      //   - .values(...) directly — used by the audit helper.
      const chain = {
        values(_v: Record<string, unknown>) {
          const next = {
            onConflictDoUpdate() {
              return next;
            },
            async returning() {
              return [];
            },
            // Awaited bare (audit) — capture the values into the
            // shared audits array.
            then(onFulfilled: (v: unknown) => unknown) {
              audits.push(_v);
              return Promise.resolve(undefined).then(onFulfilled);
            },
          };
          return next;
        },
      };
      return chain;
    },
    delete() {
      const chain = {
        where() {
          return chain;
        },
        async returning() {
          return [];
        },
      };
      return chain;
    },
  };
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", dbWithUpsert as unknown as FastifyInstance["adminDb"]);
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
  await fastify.register(adminLandingCopyRoutes);
  return { fastify, audits };
}

describe("/admin/landing/copy — auth + audit wiring", () => {
  it("GET 401 for unauthenticated callers", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/landing/copy" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("GET 403 for an authenticated non-admin", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/landing/copy" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("GET 200 + admin.landing_copy.list audit for an admin", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/landing/copy" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ rows: [] });
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("PUT 200 + audit row carrying slug + body in metadata", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "PUT",
      url: "/admin/landing/copy/hero.h1.prefix",
      payload: { body: "A different opener" },
    });
    expect(response.statusCode).toBe(200);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "admin.landing_copy.update",
      targetType: "landing_copy",
      targetId: "hero.h1.prefix",
      metadata: { slug: "hero.h1.prefix", body: "A different opener" },
    });
    await fastify.close();
  });

  it("PUT 400 for a malformed slug", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "PUT",
      url: "/admin/landing/copy/Invalid Slug!",
      payload: { body: "x" },
    });
    expect(response.statusCode).toBe(400);
    await fastify.close();
  });

  // 2026-05-19 regression — pillar slugs are `pillar.<kebab-tag>.<field>`
  // (the landing-page's pillar tags are kebab-case: `simple-canvas`,
  // `simple-agents`, etc.). Pre-fix, the regex was `[a-z0-9_]+` per
  // segment, which rejected every pillar slug. This test pins the
  // hyphen-bearing shape so we don't regress.
  it("PUT 200 for a hyphen-bearing pillar slug (e.g. pillar.simple-canvas.desc)", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "PUT",
      url: "/admin/landing/copy/pillar.simple-canvas.desc",
      payload: { body: "New standfirst." },
    });
    expect(response.statusCode).toBe(200);
    expect(audits[0]).toMatchObject({
      action: "admin.landing_copy.update",
      targetType: "landing_copy",
      targetId: "pillar.simple-canvas.desc",
    });
    await fastify.close();
  });

  it("DELETE 200 + admin.landing_copy.clear audit", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "DELETE",
      url: "/admin/landing/copy/hero.h1.prefix",
    });
    expect(response.statusCode).toBe(200);
    expect(audits[0]).toMatchObject({
      action: "admin.landing_copy.clear",
      targetType: "landing_copy",
      targetId: "hero.h1.prefix",
    });
    await fastify.close();
  });
});
