import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listCountries } from "../src/countries.js";
import { createDb } from "../src/db.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

describe.runIf(RUN_DB_TESTS)("listCountries (countries brief §2)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    await db.execute(sql`
      INSERT INTO countries (iso3, iso2, name, region_id, region_name, income_level, is_aggregate, synced_at)
      VALUES
        ('IND', 'IN', 'India', 'SAS', 'South Asia', 'LMC', false, ${syncedAt}),
        ('VNM', 'VN', 'Vietnam', 'EAS', 'East Asia & Pacific', 'LMC', false, ${syncedAt}),
        ('NPL', 'NP', 'Nepal', 'SAS', 'South Asia', 'LIC', false, ${syncedAt}),
        ('CHL', 'CL', 'Chile', 'LCN', 'Latin America & Caribbean', 'HIC', false, ${syncedAt}),
        ('RWA', 'RW', 'Rwanda', 'SSF', 'Sub-Saharan Africa', 'LIC', false, ${syncedAt}),
        ('WLD', '1W', 'World', 'NA', 'Aggregates', 'NA', true, ${syncedAt}),
        ('AFR', 'A9', 'Africa', 'NA', 'Aggregates', 'NA', true, ${syncedAt}),
        ('ARB', '1A', 'Arab World', 'NA', 'Aggregates', 'NA', true, ${syncedAt}),
        ('EAS', 'Z4', 'East Asia & Pacific', 'NA', 'Aggregates', 'NA', true, ${syncedAt})
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("excludes every aggregate row, keeping only real countries", async () => {
    const countries = await listCountries(db);
    const iso3s = countries.map((c) => c.iso3);

    expect(iso3s).toEqual(expect.arrayContaining(["IND", "VNM", "NPL", "CHL", "RWA"]));
    for (const aggregate of ["WLD", "AFR", "ARB", "EAS"]) {
      expect(iso3s).not.toContain(aggregate);
    }
    expect(countries).toHaveLength(5);
  });

  it("sorts by name", async () => {
    const countries = await listCountries(db);
    const names = countries.map((c) => c.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("returns only iso3 + name", async () => {
    const [first] = await listCountries(db);
    expect(Object.keys(first!).sort()).toEqual(["iso3", "name"]);
  });
});
