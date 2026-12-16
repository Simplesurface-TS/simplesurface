import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { countries, indicators, observations, seriesCache, sources } from "../src/schema.js";
import { warmSeriesCache } from "../src/sync/warm-series.js";
import type { WbClient } from "../src/wb/client.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

function seriesFixture(code: string, iso3: string, value: number) {
  return {
    rows: [
      {
        indicator: { id: code, value: "x" },
        country: { id: iso3, value: "x" },
        countryiso3code: iso3,
        date: "2023",
        value,
      },
    ],
    lastUpdated: "2026-01-01",
  };
}

describe.runIf(RUN_DB_TESTS)("warmSeriesCache (closeout brief item 1)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    await db.insert(sources).values([
      {
        id: "2",
        name: "World Development Indicators",
        includeByDefault: true,
        nativeFrequency: "A",
        syncedAt,
      },
    ]);
    await db.insert(countries).values({
      iso3: "IND",
      iso2: "IN",
      name: "India",
      regionId: "SAS",
      regionName: "South Asia",
      incomeLevel: "LMC",
      isAggregate: false,
      syncedAt,
    });
    await db.insert(indicators).values([
      {
        providerId: WORLD_BANK_PROVIDER_ID,
        code: "WARM.A",
        name: "Warm A",
        datasetId: "2",
        datasetName: "World Development Indicators",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "WARM.A",
        syncedAt,
      },
      {
        providerId: WORLD_BANK_PROVIDER_ID,
        code: "WARM.B",
        name: "Warm B",
        datasetId: "2",
        datasetName: "World Development Indicators",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "WARM.B",
        syncedAt,
      },
      {
        providerId: WORLD_BANK_PROVIDER_ID,
        code: "WARM.NOT.DEFAULT",
        name: "Not default corpus",
        datasetId: "2",
        datasetName: "World Development Indicators",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: false,
        isArchived: false,
        familyStem: "WARM.NOT.DEFAULT",
        syncedAt,
      },
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await db.delete(observations);
    await db.delete(seriesCache);
  });

  it("warms every default-corpus indicator for IND, skipping non-default-corpus rows", async () => {
    const calledCodes: string[] = [];
    const fetchSeries = vi.fn().mockImplementation(async (iso3s: string[], code: string) => {
      calledCodes.push(code);
      return seriesFixture(code, iso3s[0]!, 1);
    });
    const wb = { fetchSeries, fetchLastUpdated: vi.fn() } as unknown as WbClient;

    const result = await warmSeriesCache(db, wb, { resumeWithinDays: 0 });

    expect(calledCodes.sort()).toEqual(["WARM.A", "WARM.B"]);
    expect(result.indicatorsWarmed).toBe(2);
    expect(result.indicatorsFailed).toBe(0);
  });

  it("is resumable: an indicator warmed within the window is skipped on a re-run", async () => {
    const fetchSeries = vi
      .fn()
      .mockImplementation(async (iso3s: string[], code: string) =>
        seriesFixture(code, iso3s[0]!, 1)
      );
    const wb = { fetchSeries, fetchLastUpdated: vi.fn() } as unknown as WbClient;

    const first = await warmSeriesCache(db, wb, { resumeWithinDays: 7 });
    expect(first.indicatorsWarmed).toBe(2);
    fetchSeries.mockClear();

    const second = await warmSeriesCache(db, wb, { resumeWithinDays: 7 });
    expect(fetchSeries).not.toHaveBeenCalled();
    expect(second.indicatorsSkipped).toBe(2);
    expect(second.indicatorsWarmed).toBe(0);
  });

  it("a single indicator's failure doesn't abort the run, and is reported by code", async () => {
    const fetchSeries = vi.fn().mockImplementation(async (iso3s: string[], code: string) => {
      if (code === "WARM.B") throw new Error("boom");
      return seriesFixture(code, iso3s[0]!, 1);
    });
    const wb = { fetchSeries, fetchLastUpdated: vi.fn() } as unknown as WbClient;

    const result = await warmSeriesCache(db, wb, { resumeWithinDays: 0 });
    expect(result.indicatorsWarmed).toBe(1);
    expect(result.indicatorsFailed).toBe(1);
    expect(result.failedCodes).toEqual(["WARM.B"]);
  });

  it("scopes to one dataset when datasetId is given", async () => {
    await db.insert(sources).values({
      id: "9",
      name: "Other Source",
      includeByDefault: true,
      nativeFrequency: "A",
      syncedAt: new Date(),
    });
    await db.insert(indicators).values({
      providerId: WORLD_BANK_PROVIDER_ID,
      code: "OTHER.SOURCE.IND",
      name: "Other source indicator",
      datasetId: "9",
      datasetName: "Other Source",
      nativeFrequency: "A",
      topics: [],
      inDefaultCorpus: true,
      isArchived: false,
      familyStem: "OTHER.SOURCE.IND",
      syncedAt: new Date(),
    });

    const calledCodes: string[] = [];
    const fetchSeries = vi.fn().mockImplementation(async (iso3s: string[], code: string) => {
      calledCodes.push(code);
      return seriesFixture(code, iso3s[0]!, 1);
    });
    const wb = { fetchSeries, fetchLastUpdated: vi.fn() } as unknown as WbClient;

    await warmSeriesCache(db, wb, { resumeWithinDays: 0, datasetId: "9" });
    expect(calledCodes).toEqual(["OTHER.SOURCE.IND"]);

    await db.delete(observations).where(eq(observations.datasetId, "9"));
    await db.delete(seriesCache).where(eq(seriesCache.datasetId, "9"));
    await db.delete(indicators).where(eq(indicators.datasetId, "9"));
    await db.delete(sources).where(eq(sources.id, "9"));
  });
});
