/**
 * Route-level guard test for POST /internal/erase-deleted-users.
 *
 * Asserts the OIDC auth gate short-circuits BEFORE any DB work: an
 * unauthenticated call returns 401 without `fastify.adminDb` ever being
 * touched. The full success path (token → sweep) is covered by the
 * cron-auth verifier unit tests + the DB-backed erase-user suite, so
 * this test deliberately registers the route on a bare Fastify instance
 * with NO adminDb decorator — if the handler reached the sweep it would
 * throw on the missing decorator and fail the test. Mirrors
 * internal/__tests__/hard-delete-sweep.test.ts.
 */

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import internalEraseDeletedUsersRoutes from "../erase-deleted-users";

const savedEnv = {
  audience: process.env.CRON_OIDC_AUDIENCE,
  sa: process.env.CRON_SERVICE_ACCOUNT_EMAIL,
};

afterEach(() => {
  process.env.CRON_OIDC_AUDIENCE = savedEnv.audience;
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = savedEnv.sa;
});

describe("POST /internal/erase-deleted-users auth gate", () => {
  it("returns 401 with no Authorization header and never touches the DB", async () => {
    // Configure cron env so the rejection is missing_token (not
    // missing_config) — proving it's the token check, not a config gap,
    // that denies the call.
    process.env.CRON_OIDC_AUDIENCE = "https://api.example.test";
    process.env.CRON_SERVICE_ACCOUNT_EMAIL = "cron@example.iam.gserviceaccount.com";

    const app = Fastify();
    // Intentionally omit fastify.adminDb: reaching the sweep would throw.
    await app.register(internalEraseDeletedUsersRoutes);

    const res = await app.inject({
      method: "POST",
      url: "/internal/erase-deleted-users",
      payload: { dryRun: true },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });

    await app.close();
  });
});
