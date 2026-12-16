/**
 * Public marketing-content route tests.
 *
 * The endpoints are unauthenticated by design (the marketing site is
 * public). The RLS SELECT policy does the published/live filtering in
 * Postgres; the unit suite stubs `fastify.db` so it pins the shapes the
 * frontend depends on, not the SQL:
 *
 *   1. GET /content/:kind with a bad kind → 400.
 *   2. GET /content/:kind returns `{ items: [...] }` (light projection)
 *      + a cache-control header the Next data cache can re-use.
 *   3. GET /content/:kind/:slug with no matching row → 404.
 *   4. GET /content-images/:id with a malformed uuid → 400.
 *
 * SQL behaviour (ordering, RLS filtering) is covered by integration
 * tests against a real Postgres — out of scope for the unit suite.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import marketingContentPublicRoutes from "../content.js";

/**
 * A drizzle-shaped read stub: every chain node returns itself and is
 * awaitable, resolving to the canned rows. Covers both the list
 * (`.orderBy()`) and detail (`.limit()`) shapes.
 */
function makeRuntimeDbStub(rows: unknown[]): FastifyInstance["db"] {
  const chain: Record<string, unknown> = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    then(onFulfilled: (v: unknown[]) => unknown) {
      return Promise.resolve(rows).then(onFulfilled);
    },
  };
  return {
    select() {
      return chain;
    },
  } as unknown as FastifyInstance["db"];
}

describe("public marketing content routes", () => {
  it("GET /content/:kind 400 for an unknown kind", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([]));
    await fastify.register(marketingContentPublicRoutes);
    const response = await fastify.inject({ method: "GET", url: "/content/widget" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_kind" });
    await fastify.close();
  });

  it("GET /content/:kind returns an items array + cache-control header", async () => {
    const item = {
      id: "11111111-1111-1111-1111-111111111111",
      kind: "post",
      slug: "hello-world",
      title: "Hello World",
      excerpt: "An intro",
      coverImageUrl: null,
      tags: ["news"],
      publishedAt: "2026-05-01T00:00:00.000Z",
      docGroup: null,
      sortOrder: 0,
    };
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([item]));
    await fastify.register(marketingContentPublicRoutes);
    const response = await fastify.inject({ method: "GET", url: "/content/post" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [item] });
    expect(response.headers["cache-control"]).toContain("max-age=60");
    await fastify.close();
  });

  it("GET /content/:kind/:slug 404 when no row matches", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([]));
    await fastify.register(marketingContentPublicRoutes);
    const response = await fastify.inject({
      method: "GET",
      url: "/content/post/missing-slug",
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "not_found" });
    await fastify.close();
  });

  it("GET /content-images/:id 400 for a malformed uuid", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([]));
    await fastify.register(marketingContentPublicRoutes);
    const response = await fastify.inject({
      method: "GET",
      url: "/content-images/not-a-uuid",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_id" });
    await fastify.close();
  });
});
