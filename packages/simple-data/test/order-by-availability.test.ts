import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { countries, indicatorCoverage, indicators } from "../src/schema.js";
import { search } from "../src/search/index.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const POOL_SIZE = 2005;

/**
 * Pins the Gate 4 review fix: the candidate query's `LIMIT 2000` used to be
 * blind to country availability — `available_countries`/`covered_countries`
 * were computed but absent from `ORDER BY`, so a row with data for the
 * requested country could be cut in favour of one confirmed to have none,
 * with the country filter only applying AFTER rows were already discarded.
 * Confirmed live against staging (2026-08-22): with a large candidate
 * overrun, the fix retained 72 more country-relevant rows (214 vs 142) than
 * the unordered cut.
 *
 * This test constructs a deterministic, small-scale version of that same
 * failure shape: 2,005 synthetic indicators sharing identical text
 * relevance (so under the OLD ordering, ties break purely on
 * (provider_id, dataset_id, code), and a row whose code sorts last is
 * guaranteed to fall outside a 2000-row cut) — except the one indicator
 * confirmed to have data for the requested country, which must survive the
 * cut regardless of where its code sorts.
 */
describe.runIf(RUN_DB_TESTS)(
  "search() candidate cut respects country availability (Gate 4 review)",
  () => {
    const { db, pool } = createDb(TEST_DATABASE_URL);

    beforeAll(async () => {
      await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
      const syncedAt = new Date();

      // indicator_coverage.iso3 FK-references countries.iso3 (same recurring
      // gap the Gate 3 review found).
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

      const rows = Array.from({ length: POOL_SIZE }, (_, i) => {
        const code = `SYN.TOTAL.${String(i + 1).padStart(4, "0")}`;
        return {
          providerId: WORLD_BANK_PROVIDER_ID,
          code,
          // Identical name across every row -> identical fts_rank/trgm_sim for
          // "total indicator" -> under the old ordering, ties break purely on
          // code, so SYN.TOTAL.2005 (sorts last) is guaranteed excluded by a
          // LIMIT 2000 cut unless availability moves it ahead of the tie-break.
          name: "Total Indicator",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A" as const,
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: code,
          variantLabel: "",
          syncedAt,
        };
      });
      await db.insert(indicators).values(rows);

      // Only the last-sorting code has confirmed data for the requested
      // country — everything else is neither available nor confirmed-missing
      // (never warmed), the "unknown" bucket.
      await db.insert(indicatorCoverage).values({
        providerId: WORLD_BANK_PROVIDER_ID,
        datasetId: "2",
        indicatorCode: `SYN.TOTAL.${POOL_SIZE}`,
        dimensions: { iso3: "IND" },
        iso3: "IND",
        hasData: true,
        latestPeriod: "2023",
        warmedAt: syncedAt,
      });
    });

    afterAll(async () => {
      await pool.end();
    });

    it("keeps the one country-available row inside the cut even though its code sorts last among 2,005 tied-relevance candidates", async () => {
      const families = await search(db, "Total Indicator", {
        countries: ["IND"],
        includeNonDefaultCorpus: true,
      });
      const target = families.find((f) => f.familyStem === `SYN.TOTAL.${POOL_SIZE}`);
      expect(target).toBeDefined();
      expect(target!.variants[0]!.availability?.available).toEqual(["IND"]);
    });

    it("ranks the country-available row above the tied, never-warmed rows", async () => {
      const families = await search(db, "Total Indicator", {
        countries: ["IND"],
        includeNonDefaultCorpus: true,
      });
      const targetIndex = families.findIndex((f) => f.familyStem === `SYN.TOTAL.${POOL_SIZE}`);
      expect(targetIndex).toBe(0);
    });
  }
);
