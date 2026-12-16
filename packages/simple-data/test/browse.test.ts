import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCatalogFreshness, listFredReleases, listWbTopics } from "../src/browse.js";
import { createDb } from "../src/db.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

describe.runIf(RUN_DB_TESTS)("browse (Gate 4 — the Browse tab)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    await db.execute(sql`
      INSERT INTO indicators (provider_id, dataset_id, code, name, unit, dataset_name, dimensions, topics, in_default_corpus, is_archived, family_stem, native_frequency, synced_at)
      VALUES
        ('fred', '18', 'DFF', 'Federal Funds Rate', '%', 'H.15 Selected Interest Rates', '{}', '[]', true, false, 'DFF', 'D', ${syncedAt}),
        ('fred', '18', 'DPRIME', 'Bank Prime Loan Rate', '%', 'H.15 Selected Interest Rates', '{}', '[]', true, false, 'DPRIME', 'D', ${syncedAt}),
        ('fred', '50', 'UNRATE', 'Unemployment Rate', '%', 'Employment Situation', '{}', '[]', true, false, 'UNRATE', 'M', ${syncedAt}),
        ('world-bank', '2', 'NY.GDP.MKTP.CD', 'GDP (current US$)', 'current US$', 'World Development Indicators',
          '{}', '[{"id":"3","value":"Economy & Growth"}]', true, false, 'NY.GDP.MKTP', 'A', ${syncedAt}),
        ('world-bank', '2', 'SP.POP.TOTL', 'Population, total', '', 'World Development Indicators',
          '{}', '[{"id":"8","value":"Health"},{"id":"3","value":"Economy & Growth"}]', true, false, 'SP.POP.TOTL', 'A', ${syncedAt}),
        ('world-bank', '2', 'EX.NOT.IN.DEFAULT', 'Excluded indicator', '', 'World Development Indicators',
          '{}', '[{"id":"3","value":"Economy & Growth"}]', false, false, 'EX.NOT.IN.DEFAULT', 'A', ${syncedAt}),
        ('world-bank', '2', 'NO.TOPIC', 'No topic tagged', '', 'World Development Indicators',
          '{}', '[{}]', true, false, 'NO.TOPIC', 'A', ${syncedAt})
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("lists FRED releases with a series count each, sorted by name", async () => {
    const releases = await listFredReleases(db);
    expect(releases).toEqual([
      { releaseId: "50", releaseName: "Employment Situation", seriesCount: 1 },
      { releaseId: "18", releaseName: "H.15 Selected Interest Rates", seriesCount: 2 },
    ]);
  });

  it("lists WB topics with an indicator count each, one indicator counted under every topic it carries", async () => {
    const topics = await listWbTopics(db);
    expect(topics).toEqual([
      { topicId: "3", topicName: "Economy & Growth", indicatorCount: 2 },
      { topicId: "8", topicName: "Health", indicatorCount: 1 },
    ]);
  });

  it("excludes a non-default-corpus indicator from the topic count", async () => {
    const topics = await listWbTopics(db);
    const economy = topics.find((t) => t.topicId === "3");
    // 2, not 3 — EX.NOT.IN.DEFAULT carries the same topic but in_default_corpus=false.
    expect(economy?.indicatorCount).toBe(2);
  });

  it("does not surface the bare {} placeholder as a nameless topic", async () => {
    const topics = await listWbTopics(db);
    expect(topics.some((t) => t.topicId === "" || t.topicName === "")).toBe(false);
  });

  describe("getCatalogFreshness (Gate 5, 5.4)", () => {
    it("reports the newest synced_at per provider, not one blended timestamp across both", async () => {
      // This suite's beforeAll seeded every row with the same syncedAt —
      // backdate FRED specifically so a real gap exists to detect. If this
      // were a single MAX() across both providers, the WB timestamp below
      // would mask FRED being stale.
      const staleFredSync = new Date("2026-08-22T00:00:00.000Z");
      const freshWbSync = new Date("2026-08-24T00:00:00.000Z");
      await db.execute(
        sql`UPDATE indicators SET synced_at = ${staleFredSync} WHERE provider_id = 'fred'`
      );
      await db.execute(
        sql`UPDATE indicators SET synced_at = ${freshWbSync} WHERE provider_id = 'world-bank'`
      );

      const freshness = await getCatalogFreshness(db);
      const fred = freshness.find((p) => p.providerId === "fred");
      const wb = freshness.find((p) => p.providerId === "world-bank");

      expect(new Date(fred!.lastSyncedAt).toISOString()).toBe(staleFredSync.toISOString());
      expect(new Date(wb!.lastSyncedAt).toISOString()).toBe(freshWbSync.toISOString());
    });
  });
});
