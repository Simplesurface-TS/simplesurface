/**
 * The slide review is parked (Joshua, 22 Oct 2026): while SLIDE_REVIEW_ON is false its routes are not mounted, so a
 * direct call gets a 404 and can never start a billed review.
 */
import Fastify from "fastify";
import { afterAll, describe, expect, it } from "vitest";
import documentReviewRoutes, { SLIDE_REVIEW_ON } from "../review.js";

describe("slide review routes while the review is parked", () => {
  const app = Fastify();
  afterAll(() => app.close());

  it("mounts nothing: every review route answers 404", async () => {
    expect(SLIDE_REVIEW_ON).toBe(false);
    await app.register(documentReviewRoutes);
    await app.ready();
    const calls = [
      { method: "POST", url: "/documents/doc-1/review" },
      { method: "GET", url: "/documents/doc-1/review" },
      { method: "GET", url: "/documents/doc-1/review/estimate" },
      { method: "POST", url: "/documents/doc-1/review/reply" },
      { method: "POST", url: "/documents/doc-1/review/mark-posted" },
    ] as const;
    for (const c of calls) {
      const res = await app.inject({
        method: c.method,
        url: c.url,
        payload: c.method === "POST" ? {} : undefined,
      });
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(404);
    }
  });
});
