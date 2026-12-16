/**
 * Route-level guard test for POST /internal/team-spend-check: an unauthenticated call returns 401 without
 * `fastify.adminDb` ever being touched (the sweep itself is covered in lib/__tests__/team-spend-check.test.ts).
 */

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import internalTeamSpendCheckRoutes from "../team-spend-check.js";

const savedEnv = {
  audience: process.env.CRON_OIDC_AUDIENCE,
  sa: process.env.CRON_SERVICE_ACCOUNT_EMAIL,
};

afterEach(() => {
  process.env.CRON_OIDC_AUDIENCE = savedEnv.audience;
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = savedEnv.sa;
});

describe("POST /internal/team-spend-check auth gate", () => {
  it("returns 401 with no Authorization header and never touches the DB", async () => {
    // Configure the cron env so the rejection is missing_token (not
    // missing_config) — proving it's the token check, not a config gap,
    // that denies the call.
    process.env.CRON_OIDC_AUDIENCE = "https://api.example.test";
    process.env.CRON_SERVICE_ACCOUNT_EMAIL = "cron@example.iam.gserviceaccount.com";

    const app = Fastify();
    // Intentionally omit fastify.adminDb: if the handler reached the
    // sweep it would throw on the missing decorator, failing the test.
    await app.register(internalTeamSpendCheckRoutes);

    const res = await app.inject({
      method: "POST",
      url: "/internal/team-spend-check",
      payload: { dryRun: true },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });

    await app.close();
  });
});
