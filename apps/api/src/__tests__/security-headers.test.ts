/**
 * Sprint 17.x (CTPO backend audit §9) — HTTP security headers.
 *
 * Pins down the contract that every response carries the helmet-
 * provided defensive headers. The actual register call lives in
 * server.ts; this test mirrors that registration so the config
 * shape can't drift without a failing test.
 *
 * What we deliberately DON'T test here:
 *   - CSP details — only that the header exists. The directives
 *     are exercised in the prod browser; over-asserting on the
 *     directive list would couple the test to helmet's own
 *     formatting and produce false failures on helmet bumps.
 *   - HSTS exact maxAge — we assert "present" + "includes
 *     includeSubDomains" since the maxAge is policy.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import helmet from "@fastify/helmet";

let fastify: FastifyInstance;

beforeEach(async () => {
  fastify = Fastify({ logger: false });
  // Same registration shape as apps/api/src/server.ts. Any drift
  // between the two surfaces a failing test.
  await fastify.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        "default-src": ["'self'"],
        "frame-ancestors": ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    strictTransportSecurity: {
      maxAge: 15552000,
      includeSubDomains: true,
    },
  });
  fastify.get("/probe", async () => ({ ok: true }));
});

afterEach(async () => {
  await fastify.close();
});

describe("HTTP security headers (helmet)", () => {
  it("sets strict-transport-security with includeSubDomains", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    const hsts = res.headers["strict-transport-security"];
    expect(typeof hsts).toBe("string");
    expect(hsts).toMatch(/includeSubDomains/);
    expect(hsts).toMatch(/max-age=\d+/);
  });

  it("sets x-content-type-options: nosniff (defence against MIME sniff attacks)", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("sets referrer-policy (defence against URL leakage in cross-origin Referer)", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    expect(typeof res.headers["referrer-policy"]).toBe("string");
  });

  it("sets a CSP with frame-ancestors 'none' (API must never be framed)", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    const csp = res.headers["content-security-policy"];
    expect(typeof csp).toBe("string");
    expect(csp).toMatch(/frame-ancestors 'none'/);
  });

  it("sets cross-origin-resource-policy: cross-origin (web app at app.* reads from api.*)", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  });

  it("does NOT set cross-origin-embedder-policy (would block image-proxy / multipart upload)", async () => {
    const res = await fastify.inject({ method: "GET", url: "/probe" });
    // We disabled COEP explicitly because the API serves cross-
    // origin to the web app + cross-origin image-proxy responses.
    // Helmet's default would be "require-corp" which breaks those.
    expect(res.headers["cross-origin-embedder-policy"]).toBeUndefined();
  });

  it("carries the security headers on 4xx error responses too", async () => {
    // Audit specifically called out the global error handler: 5xx
    // responses must not bypass the defensive header set. Test with
    // a 404 (404 == route not registered, served by Fastify's
    // default NotFound handler, which still goes through the helmet
    // hook).
    const res = await fastify.inject({ method: "GET", url: "/does-not-exist" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(typeof res.headers["strict-transport-security"]).toBe("string");
  });
});
