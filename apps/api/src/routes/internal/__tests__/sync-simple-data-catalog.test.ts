/**
 * Route-level tests for POST /internal/sync-simple-data-catalog.
 *
 * Auth gate mirrors sweep-expired-shares.test.ts: an unauthenticated call
 * 401s before any catalog work happens. The happy path mocks the job at
 * the lib boundary (catalog-sync-job.js) — the job's own behaviour (what
 * syncCatalog does, before/after counts) belongs to
 * packages/simple-data's own DB-backed tests, not here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mockRunCatalogSyncJob = vi.fn();

class MockCatalogSyncJobUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogSyncJobUnavailableError";
  }
}

vi.mock("../../../lib/simple-data/catalog-sync-job.js", () => ({
  CatalogSyncJobUnavailableError: MockCatalogSyncJobUnavailableError,
  runCatalogSyncJob: (...args: unknown[]) => mockRunCatalogSyncJob(...args),
}));

const savedEnv = {
  audience: process.env.CRON_OIDC_AUDIENCE,
  sa: process.env.CRON_SERVICE_ACCOUNT_EMAIL,
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_OIDC_AUDIENCE = "https://api.example.test";
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = "cron@example.iam.gserviceaccount.com";
});

afterEach(() => {
  process.env.CRON_OIDC_AUDIENCE = savedEnv.audience;
  process.env.CRON_SERVICE_ACCOUNT_EMAIL = savedEnv.sa;
});

describe("POST /internal/sync-simple-data-catalog", () => {
  it("returns 401 with no Authorization header and never runs the job", async () => {
    const { default: routes } = await import("../sync-simple-data-catalog.js");
    const app = Fastify();
    await app.register(routes);

    const res = await app.inject({
      method: "POST",
      url: "/internal/sync-simple-data-catalog",
      payload: { dryRun: true },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    expect(mockRunCatalogSyncJob).not.toHaveBeenCalled();

    await app.close();
  });

  it("401s an unrecognised bearer token the same way, still never running the job", async () => {
    const { default: routes } = await import("../sync-simple-data-catalog.js");
    const app = Fastify();
    await app.register(routes);

    const res = await app.inject({
      method: "POST",
      url: "/internal/sync-simple-data-catalog",
      headers: { authorization: "Bearer not-a-real-token" },
      payload: { dryRun: true },
    });

    expect(res.statusCode).toBe(401);
    expect(mockRunCatalogSyncJob).not.toHaveBeenCalled();

    await app.close();
  });
});
