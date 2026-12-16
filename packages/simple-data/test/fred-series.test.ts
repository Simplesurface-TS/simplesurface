import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { FredClient } from "../src/fred/client.js";
import { findCatalogedFredCodes, getFredSeries } from "../src/fred/series.js";
import { FRED_PROVIDER_ID } from "../src/provider.js";
import { countries, indicators, observations } from "../src/schema.js";
import { SeriesUnavailableError } from "../src/series.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

/** Same rationale as fred-catalog.test.ts's testFredClient — no real network, still routed through the real wall-clock RateLimiter. */
function testFredClient(fetchImpl: typeof fetch) {
  return new FredClient({ apiKey: "test-key", fetchImpl, rateCapacity: 100_000 });
}

function makeFetch(opts: {
  observations: { date: string; value: string }[];
  lastUpdated?: string;
  observationCalls?: string[];
}): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(input.toString());
    if (url.pathname === "/fred/series") {
      return jsonResponse({
        realtime_start: "x",
        realtime_end: "x",
        seriess: [
          {
            id: url.searchParams.get("series_id"),
            realtime_start: "x",
            realtime_end: "x",
            title: "fetched title",
            observation_start: "1990-01-01",
            observation_end: "2026-01-01",
            frequency: "Daily",
            frequency_short: "D",
            units: "Percent",
            units_short: "%",
            seasonal_adjustment: "Not Seasonally Adjusted",
            seasonal_adjustment_short: "NSA",
            last_updated: opts.lastUpdated ?? "2026-08-20 08:00:00-05",
            popularity: 80,
          },
        ],
      });
    }
    if (url.pathname === "/fred/series/observations") {
      opts.observationCalls?.push(url.searchParams.get("series_id")!);
      return jsonResponse({
        realtime_start: "x",
        realtime_end: "x",
        observation_start: "x",
        observation_end: "x",
        units: "lin",
        output_type: 1,
        order_by: "observation_date",
        sort_order: "asc",
        count: opts.observations.length,
        offset: 0,
        limit: 100_000,
        observations: opts.observations.map((o) => ({
          realtime_start: "x",
          realtime_end: "x",
          date: o.date,
          value: o.value,
        })),
      });
    }
    throw new Error(`no fixture stubbed for ${url.pathname}`);
  }) as typeof fetch;
}

describe.runIf(RUN_DB_TESTS)("getFredSeries (Gate 4)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    // observations.iso3/series_cache.iso3 FK-reference countries.iso3 — a
    // bound FRED row (DEXINUS -> IND) needs the row to exist (same gap Gate
    // 3's review found in gate3-unified-search.test.ts).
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
        providerId: FRED_PROVIDER_ID,
        code: "DEXINUS",
        name: "India / U.S. Foreign Exchange Rate",
        datasetId: "17",
        datasetName: "H.10 Foreign Exchange Rates",
        nativeFrequency: "D",
        dimensions: { iso3: "IND" },
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "DEXINUS",
        syncedAt,
      },
      {
        providerId: FRED_PROVIDER_ID,
        code: "DCOILWTICO",
        name: "Crude Oil Prices: WTI",
        datasetId: "445",
        datasetName: "Spot Prices",
        nativeFrequency: "D",
        dimensions: {},
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "DCOILWTICO",
        syncedAt,
      },
      {
        providerId: FRED_PROVIDER_ID,
        code: "ARCHIVEDCODE",
        name: "An archived FRED series",
        datasetId: "999",
        datasetName: "Some Release",
        nativeFrequency: "M",
        dimensions: {},
        topics: [],
        inDefaultCorpus: true,
        isArchived: true,
        familyStem: "ARCHIVEDCODE",
        syncedAt,
      },
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("throws SeriesUnavailableError (not a raw fetch error) for a code not in the catalog", async () => {
    const fred = testFredClient(makeFetch({ observations: [] }));
    await expect(getFredSeries(db, fred, "17", "NOT_A_REAL_CODE", "2020", "2024")).rejects.toThrow(
      SeriesUnavailableError
    );
  });

  it("fetches live on a cache miss, converts the '.' sentinel to null, and attributes via fredAttributionText", async () => {
    const fred = testFredClient(
      makeFetch({
        observations: [
          { date: "2024-01-02", value: "83.2" },
          { date: "2024-01-03", value: "." }, // FRED's missing-value sentinel
        ],
      })
    );
    const result = await getFredSeries(db, fred, "17", "DEXINUS", "2020", "2024");

    expect(result.observations).toEqual([
      { iso3: "IND", period: "2024-01-02", frequency: "D", value: 83.2 },
      { iso3: "IND", period: "2024-01-03", frequency: "D", value: null },
    ]);
    expect(result.stale).toBe(false);
    expect(result.periodFormat).toBe("YYYY-MM-DD");
    expect(result.attribution.text).toContain("retrieved from FRED");
    expect(result.attribution.text).toContain("DEXINUS");
  });

  it("persists a bound series with iso3 set to the indicator's dimensions, not left null", async () => {
    const row = await db
      .select({ iso3: observations.iso3, dimensions: observations.dimensions })
      .from(observations)
      .where(eq(observations.indicatorCode, "DEXINUS"))
      .limit(1);
    expect(row[0]?.iso3).toBe("IND");
    expect(row[0]?.dimensions).toEqual({ iso3: "IND" });
  });

  it("persists a zero-dimension series with iso3 null, satisfying the iso3/dimensions CHECK constraint", async () => {
    const fred = testFredClient(
      makeFetch({ observations: [{ date: "2024-06-01", value: "78.5" }] })
    );
    const result = await getFredSeries(db, fred, "445", "DCOILWTICO", "2020", "2024");
    expect(result.observations[0]!.iso3).toBeNull();

    const row = await db
      .select({ iso3: observations.iso3, dimensions: observations.dimensions })
      .from(observations)
      .where(eq(observations.indicatorCode, "DCOILWTICO"))
      .limit(1);
    expect(row[0]?.iso3).toBeNull();
    expect(row[0]?.dimensions).toEqual({});
  });

  it("serves from cache on a second call within the freshness window, without a second live fetch", async () => {
    const observationCalls: string[] = [];
    const fred = testFredClient(
      makeFetch({ observations: [{ date: "2024-01-02", value: "83.2" }], observationCalls })
    );
    await getFredSeries(db, fred, "17", "DEXINUS", "2020", "2024");
    const before = observationCalls.length;

    const second = await getFredSeries(db, fred, "17", "DEXINUS", "2020", "2024");
    expect(observationCalls.length).toBe(before); // no new live call
    expect(second.observations.length).toBeGreaterThan(0);
    expect(second.stale).toBe(false);
  });

  describe("findCatalogedFredCodes (Gate 5, CPO review — GFDEBTN false-negative)", () => {
    it("returns only the codes that are default-corpus, non-archived catalog members", async () => {
      const result = await findCatalogedFredCodes(db, [
        "DEXINUS", // in catalog, default corpus, not archived
        "ARCHIVEDCODE", // in catalog but archived — see the next test
        "NOT_A_REAL_CODE", // not in catalog at all
      ]);
      expect(result).toEqual(new Set(["DEXINUS"]));
    });

    it("returns an empty set without querying for an empty input", async () => {
      const result = await findCatalogedFredCodes(db, []);
      expect(result).toEqual(new Set());
    });

    // Gate 5 report, 5.1: if Joshua rules to archive pre-approval-required
    // rows (`is_archived = true`, `in_default_corpus` left as-is), this is
    // the property that has to keep holding — an archived row must NOT be
    // treated as "in our catalog" here, so it is NOT excluded from the
    // escape hatch. Link-out isn't redistribution, so there's no reason a
    // pre-approval-required series should become unfindable via search —
    // only unranked and no longer served from our own cache. The prior test
    // already proves ARCHIVEDCODE is absent from the returned set; this one
    // states the property in the terms the ruling will actually be judged
    // on, so it doesn't need re-deriving from that one when the ruling lands.
    it("an archived FRED indicator is NOT treated as a catalog member here — so it stays visible in the escape hatch, not silently hidden by an archival decision", async () => {
      const result = await findCatalogedFredCodes(db, ["ARCHIVEDCODE"]);
      expect(result.has("ARCHIVEDCODE")).toBe(false);
    });
  });
});
