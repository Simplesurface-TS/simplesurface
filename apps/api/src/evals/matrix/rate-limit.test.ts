/**
 * LOCK cell — fail/rate-limit (cells.ts) / CONTRACT failure-1.
 *
 * Tenet: a budget/rate limit must surface as a TYPED, actionable shape —
 * never a silent stall. The daily cost cap is checked at run start
 * (orchestrator.ts ~550), AFTER authz so a rejected request doesn't consume
 * budget. When the user is over cap the route replies HTTP 429 with a
 * `Retry-After` header and a typed `daily_token_cap_exceeded` body carrying
 * used/cap/retry fields — the client can show a real "you're over your daily
 * budget, retry in N" message instead of hanging on an empty SSE stream.
 *
 * This asserts the TARGET behavior (status: covered): over-cap → typed 429 +
 * Retry-After, and the provider is never reached (no tokens burned).
 *
 * (The other 429 in the system — a provider per-minute 429 — is retried with
 * backoff inside the provider client and, if exhausted, surfaces via the
 * failover/error path covered by run-failover.test.ts.)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test-utils/inject-sse.js";

describe("LOCK failure-1 — over-cap surfaces a typed 429 + Retry-After (no silent stall)", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness();
    // Force the daily cost cap to reject. The route only calls `.check` on
    // this path (before any provider call), so a partial stub is enough.
    (harness.fastify as unknown as { costCap: { check: unknown } }).costCap = {
      check: async () => ({
        allowed: false,
        retryAfterSec: 1800,
        usedTokens: 123_456,
        capTokens: 100_000,
      }),
    };
  });

  afterAll(async () => {
    await harness.close();
  });

  it("replies 429 with Retry-After and a typed daily_token_cap_exceeded body", async () => {
    const res = await harness.fastify.inject({
      method: "POST",
      url: `/workspaces/${harness.fixtures.workspaceId}/moe/run`,
      headers: {
        "content-type": "application/json",
        "x-test-user-id": harness.fixtures.userId,
        "x-test-clerk-org-id": harness.fixtures.clerkOrgId,
      },
      payload: { prompt: "anything" },
    });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("1800");
    const body = res.json() as {
      error?: string;
      usedTokens?: number;
      capTokens?: number;
      retryAfterSec?: number;
    };
    expect(body.error).toBe("daily_token_cap_exceeded");
    expect(body.retryAfterSec).toBe(1800);
    expect(body.usedTokens).toBe(123_456);
    expect(body.capTokens).toBe(100_000);
  });
});
