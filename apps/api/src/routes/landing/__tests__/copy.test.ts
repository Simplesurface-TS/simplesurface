/**
 * Public landing-copy route test.
 *
 * The endpoint is unauthenticated by design (the marketing landing
 * page is public). We pin two shapes:
 *
 *   1. Empty DB → 200 with `{ copy: {} }`. The frontend's
 *      EditableText components rely on this shape to know "no
 *      override published" so the hardcoded fallbacks render.
 *
 *   2. Rows present → 200 with `{ copy: { [slug]: body } }`. The
 *      response is a map (not an array) so consumer code can do
 *      O(1) slug lookups on render.
 *
 * No auth contract to pin (it's deliberately public). No audit row
 * is emitted; reads against a public table don't carry one.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import landingCopyPublicRoutes from "../copy.js";

interface SlugRow {
  slug: string;
  body: string;
}

function makeRuntimeDbStub(rows: SlugRow[]): FastifyInstance["db"] {
  const chain = {
    from() {
      return chain;
    },
    then(onFulfilled: (v: SlugRow[]) => unknown) {
      return Promise.resolve(rows).then(onFulfilled);
    },
  };
  return {
    select() {
      return chain;
    },
  } as unknown as FastifyInstance["db"];
}

describe("GET /landing/copy", () => {
  it("returns an empty map when no overrides are published", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([]));
    await fastify.register(landingCopyPublicRoutes);
    const response = await fastify.inject({ method: "GET", url: "/landing/copy" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ copy: {} });
    await fastify.close();
  });

  it("collapses rows into a slug → body map", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate(
      "db",
      makeRuntimeDbStub([
        { slug: "hero.h1.prefix", body: "A different opener" },
        { slug: "hero.subtitle", body: "Word + Excel + PowerPoint." },
      ])
    );
    await fastify.register(landingCopyPublicRoutes);
    const response = await fastify.inject({ method: "GET", url: "/landing/copy" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      copy: {
        "hero.h1.prefix": "A different opener",
        "hero.subtitle": "Word + Excel + PowerPoint.",
      },
    });
    await fastify.close();
  });

  it("emits a cache-control header so the Next data cache can re-use the response", async () => {
    const fastify = Fastify({ logger: false });
    fastify.decorate("db", makeRuntimeDbStub([]));
    await fastify.register(landingCopyPublicRoutes);
    const response = await fastify.inject({ method: "GET", url: "/landing/copy" });
    // Header matches what app/page.tsx's revalidate window expects.
    expect(response.headers["cache-control"]).toContain("max-age=60");
  });
});
