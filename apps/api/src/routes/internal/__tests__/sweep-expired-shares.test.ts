/**
 * Route-level guard test for POST /internal/sweep-expired-shares.
 *
 * Asserts the OIDC auth gate short-circuits BEFORE any DB work: an
 * unauthenticated call returns 401 without `fastify.adminDb` ever
 * being touched. The full sweep behavior (which rows expire, which
 * don't) is covered by the DB-backed `lib/document-shares/__tests__/
 * sweep.test.ts` suite. Mirrors
 * internal/__tests__/reap-lapsed-subscriptions.test.ts.
 */

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import internalSweepExpiredSharesRoutes from "../sweep-expired-shares";

const savedEnv = {
  audience: process.env.CRON_OIDC_AUDIENCE,
  sa: process.env.CRON_SERVICE_ACCOUNT_EMAIL,
};

afterEach(() => {
  process.env.CRON_OIDC_AUDIENCE = savedEnv.audience;
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = savedEnv.sa;
});

describe("POST /internal/sweep-expired-shares auth gate", () => {
  it("returns 401 with no Authorization header and never touches the DB", async () => {
    process.env.CRON_OIDC_AUDIENCE = "https://api.example.test";
    process.env.CRON_SERVICE_ACCOUNT_EMAIL = "cron@example.iam.gserviceaccount.com";

    const app = Fastify();
    // Intentionally omit fastify.adminDb: reaching the sweep would throw.
    await app.register(internalSweepExpiredSharesRoutes);

    const res = await app.inject({
      method: "POST",
      url: "/internal/sweep-expired-shares",
      payload: { dryRun: true },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });

    await app.close();
  });
});
