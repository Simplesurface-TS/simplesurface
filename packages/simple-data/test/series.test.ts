import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { countries, indicators, observations, seriesCache } from "../src/schema.js";
import {
  FRESHNESS_WINDOW_MS,
  getSeries,
  revalidateInBackground,
  SeriesUnavailableError,
} from "../src/series.js";
import { WbClient } from "../src/wb/client.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const TEST_CODE = "TEST.SERIES.IND";
const TEST_ISO3 = "ZZZ";

function wbFixture(rows: unknown[], lastUpdated: string) {
  return { rows, lastUpdated };
}

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe.runIf(RUN_DB_TESTS)("getSeries (read-through cache — closeout brief item 1)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    const syncedAt = new Date();
    await db
      .insert(indicators)
      .values({
        providerId: WORLD_BANK_PROVIDER_ID,
        code: TEST_CODE,
        name: "Test series indicator",
        unit: "",
        datasetId: "2",
        datasetName: "World Development Indicators",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "TEST.SERIES.IND",
        syncedAt,
      })
      .onConflictDoNothing();
    await db
      .insert(countries)
      .values({
        iso3: TEST_ISO3,
        iso2: "ZZ",
        name: "Testland",
        regionId: "ZZZ",
        regionName: "Test Region",
        incomeLevel: "",
        isAggregate: false,
        syncedAt,
      })
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await db.delete(observations).where(eq(observations.indicatorCode, TEST_CODE));
    await db.delete(seriesCache).where(eq(seriesCache.indicatorCode, TEST_CODE));
  });

  async function readCacheRows() {
    const rows = await db
      .select({
        iso3: seriesCache.iso3,
        wbLastUpdated: seriesCache.wbLastUpdated,
        fetchedAt: seriesCache.fetchedAt,
        periodStart: seriesCache.periodStart,
        periodEnd: seriesCache.periodEnd,
      })
      .from(seriesCache)
      .where(and(eq(seriesCache.indicatorCode, TEST_CODE), inArray(seriesCache.iso3, [TEST_ISO3])));
    // iso3 is nullable in the schema only to admit a zero-dimension FRED row
    // — the inArray filter above already guarantees a real value here.
    return rows.filter((row): row is typeof row & { iso3: string } => row.iso3 !== null);
  }

  it("fetches fresh and caches when nothing is cached yet — exactly one WB round-trip", async () => {
    const fetchSeries = vi.fn().mockResolvedValue(
      wbFixture(
        [
          {
            indicator: { id: TEST_CODE, value: "Test" },
            country: { id: TEST_ISO3, value: "Testland" },
            countryiso3code: TEST_ISO3,
            date: "2023",
            value: 42,
          },
        ],
        "2026-01-01"
      )
    );
    const fetchLastUpdated = vi.fn();
    const wb = { fetchSeries, fetchLastUpdated } as unknown as WbClient;

    const result = await getSeries(db, wb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);

    // Item 1 acceptance: a cache-miss request makes exactly one WB round-trip
    // (fetchSeries), never a second fetchLastUpdated call to learn what
    // fetchSeries's own response already carried.
    expect(fetchSeries).toHaveBeenCalledTimes(1);
    expect(fetchLastUpdated).not.toHaveBeenCalled();
    expect(result.stale).toBe(false);
    expect(result.observations).toEqual([
      { iso3: TEST_ISO3, period: "2023", frequency: "A", value: 42 },
    ]);
    expect(result.attribution.wbLastUpdated).toBe("2026-01-01");
  });

  it("a cache hit within the freshness window is served with NO live WB round-trip at all", async () => {
    const primeWb = {
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: TEST_ISO3,
              date: "2023",
              value: 100,
            },
          ],
          "2026-01-01"
        )
      ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;
    await getSeries(db, primeWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);

    // A second read, same request: neither fetchSeries nor fetchLastUpdated
    // may be called on THIS read's path — that's the read-path freshness
    // probe item 1 removes. (Background revalidation is a separate,
    // fire-and-forget path, verified independently below.)
    const readOnlyWb = {
      fetchSeries: vi.fn().mockRejectedValue(new Error("must not be called on a fresh hit")),
      fetchLastUpdated: vi.fn().mockRejectedValue(new Error("must not be called on a fresh hit")),
    } as unknown as WbClient;
    const start = Date.now();
    const result = await getSeries(db, readOnlyWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);
    const elapsedMs = Date.now() - start;

    expect(readOnlyWb.fetchSeries).not.toHaveBeenCalled();
    expect(result.stale).toBe(false);
    expect(result.observations).toEqual([
      { iso3: TEST_ISO3, period: "2023", frequency: "A", value: 100 },
    ]);
    // Loose bound, not a strict latency assertion (this in-process call has
    // no network in play either way) — the point is a DB-only read, not a
    // WB round-trip that would take 50s+ against the real API.
    if (PERF) expect(elapsedMs).toBeLessThan(500);
  });

  it("background revalidation refreshes the cache when WB reports a newer lastupdated — the next read gets the new value with no further live fetch", async () => {
    const primeWb = {
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: TEST_ISO3,
              date: "2023",
              value: 1,
            },
          ],
          "2026-01-01"
        )
      ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;
    const first = await getSeries(db, primeWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);
    expect(first.observations[0]!.value).toBe(1);

    // Simulate an upstream change and run the background revalidation
    // directly (deterministic — no need to race getSeries's own
    // fire-and-forget invocation of the same function).
    const revalidateWb = {
      fetchLastUpdated: vi.fn().mockResolvedValue("2026-02-15"),
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: TEST_ISO3,
              date: "2023",
              value: 2,
            },
          ],
          "2026-02-15"
        )
      ),
    } as unknown as WbClient;
    const cacheRows = await readCacheRows();
    await revalidateInBackground(
      db,
      revalidateWb,
      "2",
      TEST_CODE,
      [TEST_ISO3],
      "2020",
      "2023",
      "A",
      cacheRows
    );
    expect(revalidateWb.fetchLastUpdated).toHaveBeenCalledTimes(1);
    expect(revalidateWb.fetchSeries).toHaveBeenCalledTimes(1);

    // The read AFTER revalidation gets the new value straight from cache —
    // no live call needed, because revalidation already wrote it.
    const readOnlyWb = {
      fetchSeries: vi.fn().mockRejectedValue(new Error("must not be called")),
      fetchLastUpdated: vi.fn().mockRejectedValue(new Error("must not be called")),
    } as unknown as WbClient;
    const second = await getSeries(db, readOnlyWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);
    expect(second.observations[0]!.value).toBe(2);
    expect(second.attribution.wbLastUpdated).toBe("2026-02-15");
    expect(readOnlyWb.fetchSeries).not.toHaveBeenCalled();
  });

  it("background revalidation makes exactly one WB call (fetchLastUpdated) and no refetch when nothing changed", async () => {
    const primeWb = {
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: TEST_ISO3,
              date: "2023",
              value: 5,
            },
          ],
          "2026-01-01"
        )
      ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;
    await getSeries(db, primeWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);

    const revalidateWb = {
      fetchLastUpdated: vi.fn().mockResolvedValue("2026-01-01"), // unchanged
      fetchSeries: vi.fn().mockRejectedValue(new Error("must not refetch when unchanged")),
    } as unknown as WbClient;
    const cacheRows = await readCacheRows();
    await revalidateInBackground(
      db,
      revalidateWb,
      "2",
      TEST_CODE,
      [TEST_ISO3],
      "2020",
      "2023",
      "A",
      cacheRows
    );
    expect(revalidateWb.fetchLastUpdated).toHaveBeenCalledTimes(1);
    expect(revalidateWb.fetchSeries).not.toHaveBeenCalled();
  });

  it("serves stale cache (never fails) when the cache has aged past the freshness window and WB is unreachable", async () => {
    const okWb = {
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: TEST_ISO3,
              date: "2023",
              value: 7,
            },
          ],
          "2026-01-01"
        )
      ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;
    await getSeries(db, okWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);

    // Age the cached row past the freshness window so the next read takes
    // the live-fetch path (not the fresh-hit path) and can exercise the
    // WB-unreachable fallback.
    const eightDaysAgo = new Date(Date.now() - FRESHNESS_WINDOW_MS - 24 * 60 * 60 * 1000);
    await db
      .update(seriesCache)
      .set({ fetchedAt: eightDaysAgo })
      .where(eq(seriesCache.indicatorCode, TEST_CODE));

    const { WbApiError } = await import("../src/wb/client.js");
    const downWb = {
      fetchSeries: vi.fn().mockRejectedValue(new WbApiError("down")),
      fetchLastUpdated: vi.fn().mockRejectedValue(new WbApiError("down")),
    } as unknown as WbClient;

    const result = await getSeries(db, downWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023);
    expect(result.stale).toBe(true);
    expect(result.observations).toEqual([
      { iso3: TEST_ISO3, period: "2023", frequency: "A", value: 7 },
    ]);
  });

  it("throws a typed error (never fabricates data) when unreachable with no cache", async () => {
    const { WbApiError } = await import("../src/wb/client.js");
    const downWb = {
      fetchSeries: vi.fn().mockRejectedValue(new WbApiError("down")),
      fetchLastUpdated: vi.fn().mockRejectedValue(new WbApiError("down")),
    } as unknown as WbClient;

    await expect(getSeries(db, downWb, "2", TEST_CODE, [TEST_ISO3], 2020, 2023)).rejects.toThrow(
      SeriesUnavailableError
    );
  });

  it("falls back to country.id when countryiso3code is empty (GEM/source 15 behaviour), but never mistakes an ISO2 id for ISO3", async () => {
    const wb = {
      fetchSeries: vi.fn().mockResolvedValue(
        wbFixture(
          [
            {
              // Verified live 2026-08-03: WB's Global Economic Monitor (source 15)
              // responses leave countryiso3code empty and put the ISO3 code in
              // country.id instead of the usual ISO2 — without a fallback, every
              // GEM observation is silently dropped.
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: TEST_ISO3, value: "Testland" },
              countryiso3code: "",
              date: "2026M02",
              value: 100,
            },
            {
              // A row with an ISO2-shaped country.id and no countryiso3code must
              // still be dropped, not miscoded as a 3-letter value.
              indicator: { id: TEST_CODE, value: "Test" },
              country: { id: "ZZ", value: "Testland (ISO2)" },
              countryiso3code: "",
              date: "2026M02",
              value: 999,
            },
          ],
          "2026-03-31"
        )
      ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;

    const result = await getSeries(db, wb, "2", TEST_CODE, [TEST_ISO3], "2026M01", "2026M02", "M");
    expect(result.observations).toEqual([
      { iso3: TEST_ISO3, period: "2026M02", frequency: "M", value: 100 },
    ]);
  });

  it("round-trips monthly and quarterly periods, preserving unpublished nulls", async () => {
    const wb = {
      fetchSeries: vi
        .fn()
        .mockResolvedValueOnce(
          wbFixture(
            [
              {
                indicator: { id: TEST_CODE, value: "Test" },
                country: { id: TEST_ISO3, value: "Testland" },
                countryiso3code: TEST_ISO3,
                date: "2026M02",
                value: 243.60693641619,
              },
              {
                indicator: { id: TEST_CODE, value: "Test" },
                country: { id: TEST_ISO3, value: "Testland" },
                countryiso3code: TEST_ISO3,
                date: "2026M03",
                value: null,
              },
            ],
            "2026-03-31"
          )
        )
        .mockResolvedValueOnce(
          wbFixture(
            [
              {
                indicator: { id: TEST_CODE, value: "Test" },
                country: { id: TEST_ISO3, value: "Testland" },
                countryiso3code: TEST_ISO3,
                date: "2025Q4",
                value: 12,
              },
            ],
            "2026-03-31"
          )
        ),
      fetchLastUpdated: vi.fn(),
    } as unknown as WbClient;

    const monthly = await getSeries(db, wb, "2", TEST_CODE, [TEST_ISO3], "2026M01", "2026M03", "M");
    const quarterly = await getSeries(db, wb, "2", TEST_CODE, [TEST_ISO3], "2025Q1", "2025Q4", "Q");

    expect(monthly.frequency).toBe("M");
    expect(monthly.observations).toContainEqual({
      iso3: TEST_ISO3,
      period: "2026M03",
      frequency: "M",
      value: null,
    });
    expect(quarterly.observations).toContainEqual({
      iso3: TEST_ISO3,
      period: "2025Q4",
      frequency: "Q",
      value: 12,
    });
    expect(wb.fetchSeries).toHaveBeenCalledTimes(2);
  });
});
