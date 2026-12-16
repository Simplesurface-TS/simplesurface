/**
 * Admin marketing-content route tests.
 *
 * Mirror of `landing-copy.test.ts`: real Fastify, real route
 * registration, stubbed adminDb. The auth-check fingerprint is the
 * `{ role, isAdmin }` select shape (see `_stub.ts`); the shared stub
 * is extended inline for the `returning()` / `update()` chains the
 * content routes use, exactly as the landing-copy test does for its
 * upsert/delete.
 *
 * What's pinned here:
 *   1. Unauthenticated callers → 401.
 *   2. Authenticated non-admin → 403 + zero audit rows.
 *   3. Admin create happy path → 201 + `admin.content.create` audit.
 *   4. Create with a non-kebab slug → 400.
 *   5. Create that hits the unique index (23505) → 409 slug_taken.
 *   6. Publish / unpublish / soft-delete → 200 + matching audit action.
 *
 * SQL behaviour (RLS, the partial unique index, COALESCE on publish)
 * is covered by integration tests against a real Postgres.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminMarketingContentRoutes from "../content.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

interface BuildOpts {
  seedUsers: UserRow[];
  authUserId: string | null;
  /** When set, route-body insert/update chains throw this from returning(). */
  throwOnWrite?: { code: string } | null;
}

async function buildFastify(
  opts: BuildOpts
): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const fakeRow = { id: "11111111-1111-1111-1111-111111111111" };

  // The shared stub doesn't model `returning()` or `update()`; the
  // content routes need both. Extend it inline (same approach as the
  // landing-copy test). `insert(...).values(...)` is dual-shape:
  //   - awaited bare → the audit helper; capture into `audits`.
  //   - `.returning()` → the create route body; resolve a fake row
  //     (or throw a driver-shaped unique violation when configured).
  const dbWithWrites = {
    ...db,
    insert(this: unknown) {
      return {
        values(values: Record<string, unknown>) {
          const next = {
            async returning() {
              if (opts.throwOnWrite) throw opts.throwOnWrite;
              return [fakeRow];
            },
            then(onFulfilled: (v: unknown) => unknown) {
              // Bare await = audit helper insert.
              audits.push(values);
              return Promise.resolve(undefined).then(onFulfilled);
            },
          };
          return next;
        },
      };
    },
    update() {
      const chain = {
        set() {
          return chain;
        },
        where() {
          return chain;
        },
        async returning() {
          if (opts.throwOnWrite) throw opts.throwOnWrite;
          return [fakeRow];
        },
      };
      return chain;
    },
  };

  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", dbWithWrites as unknown as FastifyInstance["adminDb"]);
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
  await fastify.register(adminMarketingContentRoutes);
  return { fastify, audits };
}

const validCreate = {
  kind: "post",
  slug: "hello-world",
  title: "Hello World",
  bodyJson: { type: "doc", content: [] },
  bodyHtml: "<p>Hello</p>",
};

describe("/admin/content — auth + audit wiring", () => {
  it("401 for unauthenticated callers", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const response = await fastify.inject({ method: "GET", url: "/admin/content" });
    expect(response.statusCode).toBe(401);
    await fastify.close();
  });

  it("403 + zero audit rows for an authenticated non-admin", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const response = await fastify.inject({ method: "GET", url: "/admin/content" });
    expect(response.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("create happy path → 201 + admin.content.create audit", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/content",
      payload: validCreate,
    });
    expect(response.statusCode).toBe(201);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "admin.content.create",
      actorUserId: "u-admin",
      metadata: { kind: "post", slug: "hello-world", title: "Hello World" },
    });
    await fastify.close();
  });

  it("create with a non-kebab slug → 400", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/content",
      payload: { ...validCreate, slug: "Not Kebab Case!" },
    });
    expect(response.statusCode).toBe(400);
    await fastify.close();
  });

  it("create hitting the unique index → 409 slug_taken", async () => {
    const { fastify } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
      throwOnWrite: { code: "23505" },
    });
    const response = await fastify.inject({
      method: "POST",
      url: "/admin/content",
      payload: validCreate,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "slug_taken" });
    await fastify.close();
  });

  it("publish → 200 + admin.content.publish audit", async () => {
    const id = "22222222-2222-2222-2222-222222222222";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/content/${id}/publish`,
    });
    expect(response.statusCode).toBe(200);
    expect(audits[0]).toMatchObject({
      action: "admin.content.publish",
      targetType: "marketing_content",
      targetId: id,
    });
    await fastify.close();
  });

  it("unpublish → 200 + admin.content.unpublish audit", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "POST",
      url: `/admin/content/${id}/unpublish`,
    });
    expect(response.statusCode).toBe(200);
    expect(audits[0]).toMatchObject({
      action: "admin.content.unpublish",
      targetType: "marketing_content",
      targetId: id,
    });
    await fastify.close();
  });

  it("soft-delete → 200 + admin.content.delete audit", async () => {
    const id = "44444444-4444-4444-4444-444444444444";
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const response = await fastify.inject({
      method: "DELETE",
      url: `/admin/content/${id}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ removed: 1 });
    expect(audits[0]).toMatchObject({
      action: "admin.content.delete",
      targetType: "marketing_content",
      targetId: id,
    });
    await fastify.close();
  });
});
