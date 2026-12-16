/**
 * Sprint 16.1 — Phase 2 D3 cycle 2 audit fix tests.
 *
 * Locks the rate-limit allow-list predicate's behavior across the
 * cases that matter for production safety + e2e unblocking:
 *
 *   1. /health is always exempt (load balancer + uptime probes)
 *   2. e2e test user is exempt when ctx populated (staging)
 *   3. e2e test user with WRONG id is NOT exempt (defensive)
 *   4. Other authenticated users are NOT exempt
 *   5. Pre-auth requests (no authUser) are NOT exempt unless /health
 *   6. Production case (e2eTestUserId === null) — never exempts based on user
 *
 * The test #6 case is the one that protects against a configuration
 * mistake leaking the staging exemption into production: even if
 * an attacker somehow set their authUser.id to match the staging
 * test-user UUID (which they can't, but defense-in-depth), the
 * production allow-list context has e2eTestUserId === null so the
 * exemption short-circuits before the comparison fires.
 */

import { describe, expect, it } from "vitest";
import {
  isRateLimitExempt,
  type AllowListContext,
  type RateLimitRequest,
} from "../rate-limit-allow.js";

type FakeReq = RateLimitRequest;

const E2E_USER_ID = "user_2QABCDEFGHIJKLMN";

describe("isRateLimitExempt", () => {
  it("exempts /health regardless of auth state", () => {
    const ctx: AllowListContext = { e2eTestUserId: null };
    const req: FakeReq = { url: "/health" };
    expect(isRateLimitExempt(req, ctx)).toBe(true);
  });

  it("exempts /health even when an authenticated user is hitting it", () => {
    const ctx: AllowListContext = { e2eTestUserId: E2E_USER_ID };
    const req: FakeReq = {
      url: "/health",
      authUser: { id: "user_someone_else" },
    };
    expect(isRateLimitExempt(req, ctx)).toBe(true);
  });

  it("exempts the e2e test user when ctx.e2eTestUserId is populated (staging)", () => {
    const ctx: AllowListContext = { e2eTestUserId: E2E_USER_ID };
    const req: FakeReq = {
      url: "/workspaces/abc/documents/upload",
      authUser: { id: E2E_USER_ID },
    };
    expect(isRateLimitExempt(req, ctx)).toBe(true);
  });

  it("does NOT exempt a user with a different id (defensive)", () => {
    const ctx: AllowListContext = { e2eTestUserId: E2E_USER_ID };
    const req: FakeReq = {
      url: "/workspaces/abc/moe/run",
      authUser: { id: "user_2QXYZ_NOT_THE_TEST_USER" },
    };
    expect(isRateLimitExempt(req, ctx)).toBe(false);
  });

  it("does NOT exempt unauthenticated requests outside /health", () => {
    const ctx: AllowListContext = { e2eTestUserId: E2E_USER_ID };
    const req: FakeReq = { url: "/webhooks/clerk" };
    expect(isRateLimitExempt(req, ctx)).toBe(false);
  });

  it("does NOT exempt anyone in production (e2eTestUserId === null)", () => {
    // The load-bearing case for production safety: even if a request's
    // authUser.id happens to match the staging test-user UUID, the
    // production allow-list context has e2eTestUserId === null and
    // the short-circuit fires BEFORE the id comparison.
    const ctx: AllowListContext = { e2eTestUserId: null };
    const req: FakeReq = {
      url: "/workspaces/abc/documents/upload",
      authUser: { id: E2E_USER_ID }, // doesn't matter — ctx is null
    };
    expect(isRateLimitExempt(req, ctx)).toBe(false);
  });

  it("respects ctx mutation — boot-time lookup populates after registration", () => {
    // The server wires the rate-limit allow-list BEFORE the db plugin
    // registers, so the lookup happens after the predicate is installed.
    // The predicate must read the CURRENT value of ctx.e2eTestUserId,
    // not a snapshot at registration time. Verify by mutating the ctx
    // object in-flight.
    const ctx: AllowListContext = { e2eTestUserId: null };
    const req: FakeReq = {
      url: "/workspaces/abc/moe/run",
      authUser: { id: E2E_USER_ID },
    };
    // Initially: not exempt (ctx not yet populated by boot lookup).
    expect(isRateLimitExempt(req, ctx)).toBe(false);
    // After boot-time lookup completes:
    ctx.e2eTestUserId = E2E_USER_ID;
    expect(isRateLimitExempt(req, ctx)).toBe(true);
  });
});
