import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { FRED_PROVIDER_ID, WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { countries, indicators, sources } from "../src/schema.js";
import { search } from "../src/search/index.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

/**
 * Gate 3 review (2026-08-21): the ranking rule rewrite and the cross-provider
 * dedup, exercised against the concrete case the review named — FRED's
 * `FPCPITOTLZGIND` (release 234, upstream "World Bank") mirroring WB's own
 * `FP.CPI.TOTL.ZG` for IND — plus the ranking rule's two other branches
 * (bound-country match, bound-country mismatch) and a control case (a FRED
 * row whose upstream is NOT World Bank must never be deduped away).
 */
describe.runIf(RUN_DB_TESTS)("Gate 3 — unified cross-provider search", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    // resolveRequestedCountries (search/index.ts) requires a matching,
    // non-aggregate row here for every iso3 a test passes as `countries` —
    // an empty table silently resolves every request to `[]`, which reads
    // as "no country filter" rather than failing loudly (found running this
    // for real against a live local Postgres, Gate 3 review, 2026-08-21;
    // every `availability`-asserting test below was passing for the wrong
    // reason — `requestedCountries.length === 0` — until this was added).
    await db.insert(countries).values(
      ["IND", "BRA", "PRI"].map((iso3) => ({
        iso3,
        iso2: iso3.slice(0, 2),
        name: iso3,
        regionId: "TST",
        regionName: "Test Region",
        incomeLevel: "",
        isAggregate: false,
        syncedAt,
      }))
    );
    await db.insert(sources).values({
      id: "2",
      name: "World Development Indicators",
      includeByDefault: true,
      nativeFrequency: "A",
      syncedAt,
    });

    await db.insert(indicators).values([
      // The WB original — no bound geography, country is a query parameter.
      {
        providerId: WORLD_BANK_PROVIDER_ID,
        code: "FP.CPI.TOTL.ZG",
        name: "Inflation, consumer prices (annual %)",
        datasetId: "2",
        datasetName: "World Development Indicators",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "FP.CPI.TOTL",
        variantLabel: "annual %",
        dimensions: {},
        syncedAt,
      },
      // The FRED mirror — same publisher, same number, bound to IND. This is
      // the exact pair the review asked to see collapse to one result.
      {
        providerId: FRED_PROVIDER_ID,
        code: "FPCPITOTLZGIND",
        name: "Inflation, Consumer Prices for India",
        datasetId: "234",
        datasetName: "International Financial Statistics (IFS)",
        upstreamSourceName: "World Bank",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "FPCPITOTLZGIND",
        variantLabel: "",
        dimensions: { iso3: "IND" },
        syncedAt,
      },
      // Same WB-mirror shape, but bound to a country NOBODY is requesting in
      // the dedup test below — must not collapse against the WB row for a
      // DIFFERENT country's search, and must rank low when IND is requested.
      {
        providerId: FRED_PROVIDER_ID,
        code: "FPCPITOTLZGBRA",
        name: "Inflation, Consumer Prices for Brazil",
        datasetId: "234",
        datasetName: "International Financial Statistics (IFS)",
        upstreamSourceName: "World Bank",
        nativeFrequency: "A",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "FPCPITOTLZGBRA",
        variantLabel: "",
        dimensions: { iso3: "BRA" },
        syncedAt,
      },
      // A genuine, non-mirrored FRED series bound to a country, from a
      // publisher that is NOT the World Bank — the dedup rule must leave
      // this alone even though it is a bound FRED row like the mirror is.
      {
        providerId: FRED_PROVIDER_ID,
        code: "PRLF",
        name: "Civilian Labor Force in Puerto Rico",
        datasetId: "50",
        datasetName: "Puerto Rico Data",
        upstreamSourceName: "U.S. Bureau of Labor Statistics",
        nativeFrequency: "M",
        topics: [],
        inDefaultCorpus: true,
        isArchived: false,
        familyStem: "PRLF",
        variantLabel: "",
        dimensions: { iso3: "PRI" },
        syncedAt,
      },
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("collapses the FRED World Bank mirror into the WB original for the bound country, keeping the WB row", async () => {
    const families = await search(db, "inflation consumer prices", { countries: ["IND"] });
    const matches = families.filter((f) =>
      ["FP.CPI.TOTL", "FPCPITOTLZGIND"].includes(f.familyStem)
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]!.familyStem).toBe("FP.CPI.TOTL");
    expect(matches[0]!.variants[0]!.providerId).toBe(WORLD_BANK_PROVIDER_ID);
  });

  it("does not dedup a FRED row whose upstream is not the World Bank, even though it is bound", async () => {
    const families = await search(db, "civilian labor force puerto rico", {
      countries: ["PRI"],
    });
    const match = families.find((f) => f.familyStem === "PRLF");
    expect(match).toBeDefined();
    expect(match!.variants[0]!.availability?.available).toEqual(["PRI"]);
  });

  // These two use a query text ("Brazil" alone) that shares nothing with the
  // WB row's name ("Inflation, consumer prices (annual %)"), deliberately —
  // a query that also pulled in the WB row would let the cross-provider
  // dedup remove FPCPITOTLZGBRA too (its derived code matches the WB row's
  // dedotted code the same way the India one does), which would test the
  // dedup rule by accident instead of the ranking rule these are for.
  it("boosts a bound-country FRED row when its country is requested (the Gate 0 ranking rule)", async () => {
    const families = await search(db, "Brazil", { countries: ["BRA"] });
    const match = families.find((f) => f.familyStem === "FPCPITOTLZGBRA");
    expect(match).toBeDefined();
    expect(match!.variants[0]!.availability?.available).toEqual(["BRA"]);
    expect(match!.score).toBeGreaterThan(0);
  });

  it("demotes a bound-country FRED row when a DIFFERENT country is requested, instead of showing it as if relevant", async () => {
    const families = await search(db, "Brazil", { countries: ["IND"] });
    const match = families.find((f) => f.familyStem === "FPCPITOTLZGBRA");
    expect(match).toBeDefined();
    expect(match!.variants[0]!.availability?.available).toEqual([]);
    expect(match!.variants[0]!.availability?.label).toBe("no data for IND");
    expect(match!.score).toBeLessThan(0);
  });
});
