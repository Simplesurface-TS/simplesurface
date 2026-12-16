/**
 * Tests for `sseCorsHeaders` — the load-bearing CORS-on-hijacked-SSE
 * helper.
 *
 * `reply.hijack()` bypasses Fastify's CORS hook, so every hijacked
 * Server-Sent-Events route must set Access-Control-Allow-Origin by
 * hand. When `run-executor.ts` drifted and omitted it, cross-origin
 * Expert runs streamed + persisted a clean 200 server-side but the
 * browser blocked the response and the client `fetch()` rejected with
 * "Failed to fetch". These tests pin the resolution rules so the next
 * SSE route inherits the fix instead of re-discovering the bug.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import { sseCorsHeaders } from "../sse-cors.js";

function reqWithOrigin(origin: string | undefined): FastifyRequest {
  return { headers: origin === undefined ? {} : { origin } } as FastifyRequest;
}

describe("sseCorsHeaders", () => {
  const ORIGINAL = process.env.CORS_ORIGIN;

  beforeEach(() => {
    process.env.CORS_ORIGIN = "https://app.simplesurface.ai,https://www.simplesurface.ai";
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = ORIGINAL;
  });

  it("always sets the credentials header", () => {
    const headers = sseCorsHeaders(reqWithOrigin("https://app.simplesurface.ai"));
    expect(headers["Access-Control-Allow-Credentials"]).toBe("true");
  });

  it("echoes the request Origin when it is on the allowlist", () => {
    const headers = sseCorsHeaders(reqWithOrigin("https://www.simplesurface.ai"));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://www.simplesurface.ai");
  });

  it("falls back to the first allowed origin for an off-allowlist Origin", () => {
    const headers = sseCorsHeaders(reqWithOrigin("https://evil.example.com"));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://app.simplesurface.ai");
  });

  it("falls back to the first allowed origin when no Origin header is present", () => {
    const headers = sseCorsHeaders(reqWithOrigin(undefined));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://app.simplesurface.ai");
  });

  it("defaults to localhost:3000 when CORS_ORIGIN is unset", () => {
    delete process.env.CORS_ORIGIN;
    const headers = sseCorsHeaders(reqWithOrigin(undefined));
    expect(headers["Access-Control-Allow-Origin"]).toBe("http://localhost:3000");
  });

  it("trims whitespace around comma-separated origins", () => {
    process.env.CORS_ORIGIN = " https://a.example.com , https://b.example.com ";
    const headers = sseCorsHeaders(reqWithOrigin("https://b.example.com"));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://b.example.com");
  });
});
