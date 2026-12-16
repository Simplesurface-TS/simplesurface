/**
 * Vitest setup — runs before each test file.
 *
 * Sprint 17.x (CTPO backend audit §9) — the clerk-auth test-bypass
 * is gated on BOTH `NODE_ENV !== "production"` AND
 * `ENABLE_TEST_AUTH === "1"`. The second gate exists so a staging-
 * as-prod misconfigured deploy (NODE_ENV unset → falls through the
 * "production" check) STILL cannot expose the bypass — because
 * ENABLE_TEST_AUTH is never bound in any deployed Cloud Run revision.
 *
 * Tests that exercise the bypass (via `x-test-user-id`) need this
 * env var set; rather than threading it through every test file's
 * setup, we set it globally here. Tests that verify the gate-OFF
 * behaviour (clerk-auth.test.ts:"IGNORES x-test-user-id when
 * ENABLE_TEST_AUTH is unset") explicitly delete or override it in
 * their per-test setup, which runs after this file.
 */

process.env.ENABLE_TEST_AUTH = "1";
