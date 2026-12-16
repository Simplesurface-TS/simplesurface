import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { indicators, sources } from "../src/schema.js";
import { search } from "../src/search/index.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

describe.runIf(RUN_DB_TESTS)(
  "search() dedupes a code catalogued under two sources (closeout brief item 5)",
  () => {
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
        {
          id: "6",
          name: "International Debt Statistics",
          includeByDefault: true,
          nativeFrequency: "A",
          syncedAt,
        },
      ]);
      // The literal example from the brief: same code, same concept, catalogued
      // under both WDI (2) and IDS (6).
      await db.insert(indicators).values([
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: "BN.CAB.XOKA.CD",
          name: "Current account balance (BoP, current US$)",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: "BN.CAB.XOKA",
          variantLabel: "current US$",
          syncedAt,
        },
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: "BN.CAB.XOKA.CD",
          name: "Current account balance (BoP, current US$)",
          datasetId: "6",
          datasetName: "International Debt Statistics",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: "BN.CAB.XOKA",
          variantLabel: "current US$",
          syncedAt,
        },
        // A GDP family purely so the money-test regression can be exercised
        // in the same seeded DB without pulling in the full recorded fixture.
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: "NY.GDP.MKTP.CD",
          name: "GDP (current US$)",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: "NY.GDP.MKTP",
          variantLabel: "current US$",
          syncedAt,
        },
      ]);
    });

    afterAll(async () => {
      await pool.end();
    });

    it("returns exactly one 'current account balance' row, not two", async () => {
      const families = await search(db, "current account balance", { countries: ["IND"] });
      const matches = families.filter((f) => f.familyStem === "BN.CAB.XOKA");
      expect(matches).toHaveLength(1);
      expect(matches[0]!.datasetId).toBe("2"); // WDI preferred
      expect(matches[0]!.variants).toHaveLength(1);
    });

    it("the money test still passes: GDP ranks NY.GDP.MKTP first", async () => {
      const families = await search(db, "GDP", { countries: ["IND"] });
      expect(families[0]!.familyStem).toBe("NY.GDP.MKTP");
    });
  }
);
