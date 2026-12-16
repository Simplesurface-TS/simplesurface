/**
 * Rate-limit allow-list predicate.
 *
 * Sprint 16.1 — Phase 2 D3 cycle 2 audit fix.
 *
 * # Why this module exists
 *
 * The global API rate limit is **120 req/min per authenticated user**
 * (or per IP for pre-auth routes). It exists to bound abuse from a
 * single tenant — analyst-driven workloads peak at ~50–100 req/min
 * even during a Moe-driven research burst, so 120 has comfortable
 * headroom for real users.
 *
 * The Playwright e2e suite is the structural exception. It compresses
 * 24+ tests into ~90 seconds against the SAME Clerk test user (one
 * `storageState`), generating ~180+ requests in a 2-minute window.
 * Variance bursts cross 120/min and the next batch of requests gets
 * 429-rejected — manifesting as flaky failures in whichever test
 * happens to run during the burst (Sprint 15 A8 was the symptom that
 * surfaced this in cycle 2 of the Phase 2 D3 chain).
 *
 * # The fix shape
 *
 * Boot-time DB lookup of the test user's Clerk userId via the
 * existing `CLERK_TEST_USER_WORKSPACE_ID` secret (already provisioned
 * in staging Cloud Run; absent in production). The userId is cached
 * in the allow-list context; the rate-limit allow-list predicate
 * (this module) checks `req.authUser.id` against it on every
 * request.
 *
 * # Why this is the long-term fix
 *
 *   1. Production rate limit unchanged — analyst protection unaffected.
 *   2. Staging exemption is **bounded**: only the workspace owner of
 *      the existing CLERK_TEST_USER_WORKSPACE_ID workspace, only when
 *      that secret is provisioned in env. Prod has no such secret →
 *      no exemption ever applies.
 *   3. No new secrets to provision; reuses the staging-only env-var
 *      already wired through cloudbuild.yaml.
 *   4. Predicate is unit-testable in isolation — regressions trip the
 *      suite, not 11 minutes into a D3 e2e run.
 *   5. The fact-of-exemption is logged at boot (operator-visible) and
 *      the predicate is a 4-line pure function (reviewer-auditable).
 */

/**
 * Resolved at server startup. Mutable because the DB lookup happens
 * after the rate-limit plugin is registered (see server.ts), and the
 * predicate must close over the current value.
 */
export interface AllowListContext {
  /**
   * Clerk userId of the e2e test user, or null if (a) the env var
   * is unset (production), (b) the workspace lookup returned no row,
   * or (c) the lookup failed at boot. In any of those cases the
   * exemption is a no-op and rate limiting applies normally.
   */
  e2eTestUserId: string | null;
}

/**
 * Minimal request shape the predicate exercises. Defined locally so
 * tests can construct fake requests without satisfying the full
 * `FastifyRequest`/`AuthUser` interfaces — the predicate only reads
 * two properties and locking it to `Pick<FastifyRequest, ...>` would
 * force tests to forge fields the predicate never touches.
 */
export interface RateLimitRequest {
  url: string;
  authUser?: { id: string };
}

/**
 * Returns true if the request should bypass rate limiting.
 *
 * Two exemption paths:
 *   1. Health check — never throttled (load balancer + uptime probes).
 *   2. The e2e test user — only in staging, only when the boot-time
 *      lookup populated `ctx.e2eTestUserId`.
 *
 * Pure function. Take `ctx` by reference so callers can mutate the
 * cached userId after this predicate is wired into the rate-limit
 * plugin (boot-order constraint: db plugin registers AFTER rate-limit
 * plugin, so the lookup happens AFTER the predicate is installed).
 */
export function isRateLimitExempt(req: RateLimitRequest, ctx: AllowListContext): boolean {
  // Health + readiness probes never throttled — keeps Cloud Run + LB
  // probes honest even if a noisy neighbor saturates the global budget.
  // (Sprint 43 added /ready; it must be exempt for the same reason
  // /health is — a throttled probe reads as an unhealthy instance.)
  if (req.url === "/health" || req.url === "/ready") return true;
  // Staging-only e2e test-user exemption. Returns false (rate limit
  // applies) when ctx.e2eTestUserId is null, which is always the case
  // in production where CLERK_TEST_USER_WORKSPACE_ID is unset.
  if (ctx.e2eTestUserId && req.authUser?.id === ctx.e2eTestUserId) {
    return true;
  }
  return false;
}
