/**
 * Route-level guard test for POST /internal/founder-digest: an unauthenticated call returns 401 without
 * `fastify.adminDb` ever being touched (the digest itself is covered in lib/__tests__/founder-alerts-db.test.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import internalFounderDigestRoutes from "../founder-digest.js";

const savedEnv = {
  audience: process.env.CRON_OIDC_AUDIENCE,
  sa: process.env.CRON_SERVICE_ACCOUNT_EMAIL,
};

afterEach(() => {
  process.env.CRON_OIDC_AUDIENCE = savedEnv.audience;
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = savedEnv.sa;
});

describe("POST /internal/founder-digest auth gate", () => {
  it("returns 401 with no Authorization header and never touches the DB", async () => {
    process.env.CRON_OIDC_AUDIENCE = "https://api.example.test";
    process.env.CRON_SERVICE_ACCOUNT_EMAIL = "cron@example.iam.gserviceaccount.com";
    const app = Fastify();
    // No adminDb decorated: reaching the digest would throw and fail the test.
    await app.register(internalFounderDigestRoutes);
    const res = await app.inject({
      method: "POST",
      url: "/internal/founder-digest",
      payload: { dryRun: true },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    await app.close();
  });
});
