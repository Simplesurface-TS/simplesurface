/**
 * DB-backed test for the scheduled catalog-sync job (closeout brief item
 * 3). `syncCatalog` itself is exhaustively tested in
 * packages/simple-data's own suite against a recorded WB fixture; this
 * only proves the job wrapper's OWN behaviour — dryRun never contacts WB,
 * a real run reports before/after counts — using the local databank_test
 * database directly (no WB fixture needed: dryRun never calls it, and the
 * real-run assertions only check that counts were captured, not specific
 * WB content).
 */

import { createDb } from "@simplesurface/simple-data";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mockSyncCatalog = vi.fn();

// Partial mock: keep the real `createDb` (the DB-backed tests below need a
// real connection to the local test DB) but replace `syncCatalog` and
// `WbClient` so the "real run" test never actually contacts the World Bank.
// `syncCatalog` itself is exhaustively tested against a recorded fixture in
// packages/simple-data's own suite — this only proves catalog-sync-job.ts
// calls it and reports the result, not that syncCatalog itself is correct.
vi.mock("@simplesurface/simple-data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@simplesurface/simple-data")>();
  return {
    ...actual,
    syncCatalog: (...args: unknown[]) => mockSyncCatalog(...args),
    WbClient: class {},
  };
});

const TEST_DATABASE_URL =
  process.env.SIMPLE_DATA_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres@localhost:5432/databank_test";

const RUN_DB_TESTS =
  typeof (process.env.SIMPLE_DATA_DATABASE_URL ?? process.env.TEST_DATABASE_URL) === "string" &&
  (process.env.SIMPLE_DATA_DATABASE_URL ?? process.env.TEST_DATABASE_URL)!.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN_DB_TESTS)("runCatalogSyncJob (closeout brief item 3)", () => {
  const savedUrl = process.env.SIMPLE_DATA_DATABASE_URL;

  beforeAll(() => {
    process.env.SIMPLE_DATA_DATABASE_URL = TEST_DATABASE_URL;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    if (savedUrl === undefined) delete process.env.SIMPLE_DATA_DATABASE_URL;
    else process.env.SIMPLE_DATA_DATABASE_URL = savedUrl;
  });

  it("dryRun reports current row counts without touching the World Bank or mutating anything", async () => {
    const { db, pool } = createDb(TEST_DATABASE_URL);
    const before = await db
      .execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM indicators`)
      .then((r) => r.rows[0]!.n);
    await pool.end();

    const { runCatalogSyncJob } = await import("../catalog-sync-job.js");
    const result = await runCatalogSyncJob({ dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.after).toBeUndefined();
    expect(result.sync).toBeUndefined();
    expect(result.before.indicators).toBe(before);
  });

  it("a real run calls syncCatalog once and reports before/after counts + the sync result", async () => {
    mockSyncCatalog.mockResolvedValue({
      indicatorCount: 1,
      sourceCount: 1,
      countryCount: 1,
      defaultCorpusCount: 1,
      aggregateCount: 0,
    });

    const { runCatalogSyncJob } = await import("../catalog-sync-job.js");
    const result = await runCatalogSyncJob({ dryRun: false });

    expect(mockSyncCatalog).toHaveBeenCalledTimes(1);
    expect(result.dryRun).toBe(false);
    expect(result.after).toBeDefined();
    expect(result.sync).toEqual({
      indicatorCount: 1,
      sourceCount: 1,
      countryCount: 1,
      defaultCorpusCount: 1,
      aggregateCount: 0,
    });
  });

  it("wraps a syncCatalog failure in CatalogSyncJobUnavailableError rather than throwing raw", async () => {
    mockSyncCatalog.mockRejectedValue(new Error("WB unreachable"));
    const { runCatalogSyncJob, CatalogSyncJobUnavailableError } =
      await import("../catalog-sync-job.js");
    await expect(runCatalogSyncJob({ dryRun: false })).rejects.toThrow(
      CatalogSyncJobUnavailableError
    );
  });

  it("throws CatalogSyncJobUnavailableError when SIMPLE_DATA_DATABASE_URL is unset", async () => {
    delete process.env.SIMPLE_DATA_DATABASE_URL;
    const { runCatalogSyncJob, CatalogSyncJobUnavailableError } =
      await import("../catalog-sync-job.js");
    await expect(runCatalogSyncJob({ dryRun: true })).rejects.toThrow(
      CatalogSyncJobUnavailableError
    );
    process.env.SIMPLE_DATA_DATABASE_URL = TEST_DATABASE_URL;
  });
});
