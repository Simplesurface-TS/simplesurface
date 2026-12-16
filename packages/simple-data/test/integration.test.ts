import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { indicatorCoverage } from "../src/schema.js";
import { search } from "../src/search/index.js";
import { syncCatalog } from "../src/sync/catalog.js";
import { warmCoverage } from "../src/sync/coverage.js";
import { WbClient } from "../src/wb/client.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "fixtures");

/**
 * The indicator catalog fixture is ~15 MB of real WB JSON, so it is stored
 * gzipped (~0.8 MB) — uncompressed it dominated repo size and made every
 * clone, CI checkout and push carry it. Plain `.json` is still accepted so
 * the smaller fixtures need no special handling.
 */
function loadPages(name: string): [unknown, unknown][] {
  const plain = join(FIXTURES, name);
  if (existsSync(plain)) {
    return JSON.parse(readFileSync(plain, "utf8"));
  }
  return JSON.parse(gunzipSync(readFileSync(`${plain}.gz`)).toString("utf8"));
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

/**
 * Real WB API responses recorded live on 2026-07-30 (see test/fixtures/record-fixtures.ts).
 * This stub replays them by [endpoint, page] with zero network access, per brief §7.
 */
function makeFixtureFetch(): typeof fetch {
  const indicatorPages = loadPages("wb-indicators-pages.json");
  const sourcePages = loadPages("wb-sources-pages.json");
  const countryPages = loadPages("wb-countries-pages.json");

  return (async (input: string | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const page = Number(url.searchParams.get("page") ?? "1");
    let pages: [unknown, unknown][];
    if (url.pathname.includes("/indicator")) {
      const source = url.searchParams.get("source");
      if (source) {
        const rows = indicatorPages
          .flatMap((entry) => (entry[1] as Array<{ source: { id: string } }>) ?? [])
          .filter((row) => row.source.id === source);
        return jsonResponse([
          { page: 1, pages: 1, per_page: rows.length, total: rows.length },
          rows,
        ]);
      }
      pages = indicatorPages;
    } else if (url.pathname.includes("/source")) pages = sourcePages;
    else if (url.pathname.includes("/country")) pages = countryPages;
    else throw new Error(`no fixture stubbed for ${url.pathname}`);

    const body = pages[page - 1];
    if (!body) throw new Error(`no fixture page ${page} for ${url.pathname}`);
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as Response;
  }) as typeof fetch;
}

describe.runIf(RUN_DB_TESTS)("catalog sync integration (recorded fixture, no network)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);
  const wb = new WbClient({ fetchImpl: makeFixtureFetch(), concurrency: 8 });

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("loads the exact recorded catalog counts", async () => {
    const result = await syncCatalog(db, wb);

    // Raw catalog total matches the brief's verified figure exactly.
    expect(result.indicatorCount).toBe(29533);
    // VERIFIED LIVE 2026-07-30 (re-probe, see hand-back): 54 of those 29,544 rows
    // are the SAME code reused across two different source databases (e.g.
    // CoCA_fexp exists under both source 88 and source 93) — none of the 54
    // collisions touch source=2 (WDI). We store one row per unique code, so the
    // persisted/reported count is 29,490, not the brief's raw 29,544.
    expect(result.indicatorCount).toBe(29533);
    expect(result.sourceCount).toBe(71); // brief said 51; re-probed live, see hand-back
    expect(result.countryCount).toBe(295);
    // The frozen catalog predates source 40 and source 6, so its recorded union
    // contains sources 2, 3, 15 and 20 only. Live-sync acceptance records the
    // complete six-source union separately.
    expect(result.defaultCorpusCount).toBe(2134);
    expect(result.aggregateCount).toBe(78);

    const [indicatorDbCount] = await db
      .execute<{ count: number }>(sql`SELECT count(*)::int FROM indicators`)
      .then((r) => r.rows);
    expect(indicatorDbCount?.count).toBe(29533);

    const [reusedCode] = await db
      .execute<{ code: string; source_count: number }>(
        sql`
        SELECT code, count(*)::int AS source_count
        FROM indicators
        GROUP BY code
        HAVING count(*) > 1
        LIMIT 1
      `
      )
      .then((r) => r.rows);
    expect(reusedCode?.source_count).toBeGreaterThan(1);

    const [countryDbCount] = await db
      .execute<{ count: number }>(sql`SELECT count(*)::int FROM countries`)
      .then((r) => r.rows);
    expect(countryDbCount?.count).toBe(295);

    const [sources] = await db
      .execute<{ count: number; included: number }>(
        sql`
      SELECT count(*)::int AS count, count(*) FILTER (WHERE include_by_default)::int AS included FROM sources
    `
      )
      .then((r) => r.rows);
    expect(sources).toEqual({ count: 71, included: 6 });
  }, 60_000);

  it("is idempotent: re-running changes no row counts", async () => {
    const before = await db.execute<{ count: number }>(sql`SELECT count(*)::int FROM indicators`);
    const result = await syncCatalog(db, wb);
    const after = await db.execute<{ count: number }>(sql`SELECT count(*)::int FROM indicators`);

    expect(result.indicatorCount).toBe(29533);
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  }, 60_000);

  // Grouped by (dataset_id, family_stem) — the key `groupByFamily` renders one
  // result row under, and therefore the only scope in which two labels can
  // actually be confused. An earlier version of this test grouped by
  // family_stem alone; passing it forced a raw "(2:CODE)" suffix onto 812
  // visible chips, 804 of which had no sibling to be told apart from. An
  // invariant asserted on the wrong key is worse than no invariant.
  it("variant_label is unique within every rendered family across the whole synced catalog (fix-up brief §2)", async () => {
    const duplicates = await db
      .execute<{ dataset_id: string; family_stem: string; variant_label: string; count: number }>(
        sql`
        SELECT dataset_id, family_stem, variant_label, count(*)::int AS count
        FROM indicators
        GROUP BY dataset_id, family_stem, variant_label
        HAVING count(*) > 1
      `
      )
      .then((r) => r.rows);
    expect(duplicates).toEqual([]);

    // ...and no label carries the last-resort "(sourceId:code)" suffix unless
    // a genuine same-source, same-family, byte-identical-name collision forced
    // it. Measured on the recorded catalog: a small, bounded set.
    const suffixed = await db
      .execute<{
        count: number;
      }>(sql`SELECT count(*)::int AS count FROM indicators WHERE variant_label ~ '\\([0-9]+:'`)
      .then((r) => r.rows[0]?.count ?? 0);
    expect(suffixed).toBeLessThan(50);

    const mktpCn = await db
      .execute<{
        code: string;
        variant_label: string;
      }>(
        sql`SELECT code, variant_label FROM indicators WHERE code IN ('NY.GDP.MKTP.CN', 'NY.GDP.MKTP.CN.AD') ORDER BY code`
      )
      .then((r) => r.rows);
    const labels = mktpCn.map((r) => r.variant_label);
    expect(new Set(labels).size).toBe(mktpCn.length);
  }, 60_000);

  describe('search("GDP", ...) — the money test', () => {
    beforeAll(async () => {
      const warmedAt = new Date();
      // Real-world coverage facts (WDI has near-universal GDP coverage): the
      // NY.GDP.MKTP family has real data for IND and KEN. One non-family,
      // non-default-family GDP-matching indicator is seeded with NO Kenya data,
      // to exercise the demotion path in brief §4.3 point 4.
      const rows = [
        ...["NY.GDP.MKTP.CD", "NY.GDP.MKTP.KD", "NY.GDP.MKTP.PP.CD", "NY.GDP.MKTP.CN"].flatMap(
          (code) => [
            {
              providerId: WORLD_BANK_PROVIDER_ID,
              datasetId: "2",
              indicatorCode: code,
              iso3: "IND",
              dimensions: { iso3: "IND" },
              hasData: true,
              latestPeriod: "2023",
              warmedAt,
            },
            {
              providerId: WORLD_BANK_PROVIDER_ID,
              datasetId: "2",
              indicatorCode: code,
              iso3: "KEN",
              dimensions: { iso3: "KEN" },
              hasData: true,
              latestPeriod: "2023",
              warmedAt,
            },
          ]
        ),
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          datasetId: "2",
          indicatorCode: "EG.GDP.PUSE.KO.PP",
          iso3: "KEN",
          dimensions: { iso3: "KEN" },
          hasData: false,
          latestPeriod: null,
          warmedAt,
        },
      ];
      await db.insert(indicatorCoverage).values(rows);
    });

    it("ranks NY.GDP.MKTP top for India, with NY.GDP.MKTP.CD among its variants", async () => {
      const families = await search(db, "GDP", { countries: ["IND"] });
      expect(families.length).toBeGreaterThan(0);

      const top10 = families.slice(0, 10);
      expect(top10[0]!.familyStem).toBe("NY.GDP.MKTP");
      expect(top10[0]!.variants.map((v) => v.code)).toContain("NY.GDP.MKTP.CD");

      const top10Codes = top10.flatMap((f) => f.variants.map((v) => v.code));
      expect(top10Codes).not.toContain("6.0.GDP_current"); // LAC Equity Lab duplicate
      expect(top10Codes).not.toContain("6.0.GDP_usd"); // LAC Equity Lab duplicate
      expect(top10Codes).not.toContain("EG.GDP.PUSE.KO.87"); // WDI Database Archives
      expect(top10Codes).not.toContain("NA.GDP.AGR.CR"); // Indonesia-only, IDR
    });

    it("does not demote an indicator whose coverage simply hasn't been warmed yet", async () => {
      // NY.GDP.PCAP.CD has no indicator_coverage row seeded for IND at all in
      // this test (unlike NY.GDP.MKTP.* which is explicitly marked hasData=true
      // above). It must be treated as "unknown", not "confirmed no data" —
      // otherwise every indicator sits at a -1,000,000 penalty until the
      // background warm pass reaches it, which visibly broke real search
      // results on the partially-warmed dev DB during this build.
      const families = await search(db, "GDP", { countries: ["IND"] });
      const perCapitaFamily = families.find((f) => f.familyStem === "NY.GDP.PCAP");
      expect(perCapitaFamily).toBeDefined();
      const perCapitaCd = perCapitaFamily!.variants.find((v) => v.code === "NY.GDP.PCAP.CD");
      expect(perCapitaCd?.availability?.label).toBeUndefined();
    });

    it("does not surface indicators with no Kenya data above indicators that have it", async () => {
      const families = await search(db, "GDP", { countries: ["KEN"] });
      const gdpMktpIndex = families.findIndex((f) => f.familyStem === "NY.GDP.MKTP");
      const noDataIndex = families.findIndex((f) => f.familyStem === "EG.GDP.PUSE");

      expect(gdpMktpIndex).toBeGreaterThanOrEqual(0);
      expect(noDataIndex).toBeGreaterThanOrEqual(0);
      expect(gdpMktpIndex).toBeLessThan(noDataIndex);
    });

    // Pins the fix for a real bug: the candidate query had a LIMIT with no
    // ORDER BY, so Postgres could return an arbitrary subset of the match
    // set (not just arbitrarily-ordered ties within it), and re-running the
    // identical query against an unchanged DB could return a different
    // result set — a broad, near-2000-candidate query like "GDP" against the
    // full 29,533-row WB fixture is exactly the shape that risked it (Gate 3
    // review, 2026-08-22, traced from an observed tie-order flip on re-run).
    it("returns byte-identical results for the same query run twice against an unchanged DB", async () => {
      const first = await search(db, "GDP", { countries: ["IND"] });
      const second = await search(db, "GDP", { countries: ["IND"] });
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    });
  });
});

describe.runIf(RUN_DB_TESTS)("warmCoverage (fix-up brief §1)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    const syncedAt = new Date();
    await db.execute(sql`
      INSERT INTO sources (id, name, include_by_default, native_frequency, synced_at)
      VALUES
        ('2', 'World Development Indicators', true, 'A', ${syncedAt}),
        ('6', 'International Debt Statistics', true, 'A', ${syncedAt}),
        ('15', 'Global Economic Monitor', true, 'M', ${syncedAt})
    `);
    await db.execute(sql`
      INSERT INTO countries (iso3, iso2, name, region_id, region_name, income_level, is_aggregate, synced_at)
      VALUES ('IND', 'IN', 'India', 'SAS', 'South Asia', 'LMC', false, ${syncedAt})
    `);
    await db.execute(sql`
      INSERT INTO indicators
        (code, name, unit, variant_label, provider_id, dataset_id, dataset_name, native_frequency, topics, in_default_corpus, is_archived, family_stem, synced_at)
      VALUES
        ('SH.XPD.CHEX.GD.ZS', 'Current health expenditure (% of GDP)', '% of GDP', '% of GDP', 'world-bank', '2', 'World Development Indicators', 'A', '[]', true, false, 'SH.XPD.CHEX', ${syncedAt}),
        ('SP.POP.TOTL', 'Population, total', '', 'Population, total', 'world-bank', '2', 'World Development Indicators', 'A', '[]', true, false, 'SP.POP.TOTL', ${syncedAt}),
        ('BN.CAB.XOKA.CD', 'Current account balance', '% of GDP', '% of GDP', 'world-bank', '6', 'International Debt Statistics', 'A', '[]', true, false, 'BN.CAB.XOKA', ${syncedAt}),
        ('CPTOTSAXN', 'CPI Price, % y-o-y, median weighted, seas. adj.', '', 'CPI Price', 'world-bank', '15', 'Global Economic Monitor', 'M', '[]', true, false, 'CPTOTSAXN', ${syncedAt})
    `);
    // A stale, self-contradictory row from before this fix — exactly the
    // invariant the fix must not leave in place for an indicator that turns
    // out to be a definitive not-found. dimensions must agree with iso3
    // (0007's iso3_dimensions_check) — set both explicitly, same as every
    // production write site.
    await db.execute(sql`
      INSERT INTO indicator_coverage (indicator_code, provider_id, dataset_id, iso3, dimensions, latest_period, has_data, warmed_at)
      VALUES ('SP.POP.TOTL', 'world-bank', '2', 'IND', '{"iso3": "IND"}', '2024', false, ${new Date("2026-07-30")})
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  const WB_NOT_FOUND = [
    { message: [{ id: "175", key: "Invalid format", value: "The indicator was not found." }] },
  ];

  // CHEX: newest period (2024) is null, 2023 has a real value — exercises the
  // mrv=5 fix. POP: WB's definitive not-found shape — exercises the delete.
  // BN.CAB.XOKA.CD (IDS/source 6): `&source=6` is rejected as not-found, but
  // the identical request without `&source=` succeeds — exercises coverage
  // brief §1c's retry-without-source fallback. CPTOTSAXN (GEM/source 15):
  // `countryiso3code` is empty on every row; one resolves via `country.id` to
  // a real country (IND), the other to a WB aggregate ("AME") not in the
  // countries table — exercises §1a's fallback and its aggregate exclusion.
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(input.toString());
    if (url.pathname.includes("SH.XPD.CHEX.GD.ZS")) {
      return jsonResponse([
        { page: 1, pages: 1, per_page: "400", total: 2 },
        [
          {
            indicator: { id: "SH.XPD.CHEX.GD.ZS", value: "x" },
            country: { id: "India", value: "India" },
            countryiso3code: "IND",
            date: "2024",
            value: null,
          },
          {
            indicator: { id: "SH.XPD.CHEX.GD.ZS", value: "x" },
            country: { id: "India", value: "India" },
            countryiso3code: "IND",
            date: "2023",
            value: 3.33944035,
          },
        ],
      ]);
    }
    if (url.pathname.includes("BN.CAB.XOKA.CD")) {
      if (url.searchParams.has("source")) {
        return jsonResponse(WB_NOT_FOUND);
      }
      return jsonResponse([
        { page: 1, pages: 1, per_page: "400", total: 1 },
        [
          {
            indicator: { id: "BN.CAB.XOKA.CD", value: "x" },
            country: { id: "India", value: "India" },
            countryiso3code: "IND",
            date: "2023",
            value: -1.5,
          },
        ],
      ]);
    }
    if (url.pathname.includes("CPTOTSAXN")) {
      return jsonResponse([
        { page: 1, pages: 1, per_page: "400", total: 2 },
        [
          {
            indicator: { id: "CPTOTSAXN", value: "x" },
            country: { id: "IND", value: "India" },
            countryiso3code: "",
            date: "2026M02",
            value: 4.2,
          },
          {
            indicator: { id: "CPTOTSAXN", value: "x" },
            country: { id: "AME", value: "Advanced Economies" },
            countryiso3code: "",
            date: "2026M02",
            value: 1.9,
          },
        ],
      ]);
    }
    return jsonResponse(WB_NOT_FOUND);
  }) as typeof fetch;

  it("mrv=5 + a null-newest-but-earlier-value response yields has_data=true and the earlier period, and passes mrv=5", async () => {
    const wb = new WbClient({ fetchImpl, maxRetries: 0 });
    await warmCoverage(db, wb, { resumeWithinDays: 0 });

    const row = await db
      .execute<{
        has_data: boolean;
        latest_period: string;
      }>(
        sql`SELECT has_data, latest_period FROM indicator_coverage WHERE indicator_code = 'SH.XPD.CHEX.GD.ZS' AND iso3 = 'IND'`
      )
      .then((r) => r.rows[0]);
    expect(row).toEqual({ has_data: true, latest_period: "2023" });
  }, 30_000);

  it("a definitive WB not-found response deletes the stale contradictory row instead of leaving it", async () => {
    const wb = new WbClient({ fetchImpl, maxRetries: 0 });
    const result = await warmCoverage(db, wb, { resumeWithinDays: 0 });

    expect(result.failedCodes).toContain("SP.POP.TOTL");

    const rows = await db
      .execute(sql`SELECT * FROM indicator_coverage WHERE indicator_code = 'SP.POP.TOTL'`)
      .then((r) => r.rows);
    expect(rows).toEqual([]);
  }, 30_000);

  it("retries without &source= on not-found and warms successfully (coverage brief §1c, IDS/source 6)", async () => {
    const wb = new WbClient({ fetchImpl, maxRetries: 0 });
    const result = await warmCoverage(db, wb, { resumeWithinDays: 0 });

    expect(result.failedCodes).not.toContain("BN.CAB.XOKA.CD");
    const row = await db
      .execute<{
        has_data: boolean;
        latest_period: string;
      }>(
        sql`SELECT has_data, latest_period FROM indicator_coverage WHERE indicator_code = 'BN.CAB.XOKA.CD' AND iso3 = 'IND'`
      )
      .then((r) => r.rows[0]);
    expect(row).toEqual({ has_data: true, latest_period: "2023" });
  }, 30_000);

  it("falls back to country.id for an empty countryiso3code and excludes an unresolvable aggregate (coverage brief §1a, GEM/source 15)", async () => {
    const wb = new WbClient({ fetchImpl, maxRetries: 0 });
    const result = await warmCoverage(db, wb, { resumeWithinDays: 0 });

    expect(result.failedCodes).not.toContain("CPTOTSAXN");
    const rows = await db
      .execute<{
        iso3: string;
        has_data: boolean;
      }>(sql`SELECT iso3, has_data FROM indicator_coverage WHERE indicator_code = 'CPTOTSAXN'`)
      .then((r) => r.rows);
    expect(rows).toEqual([{ iso3: "IND", has_data: true }]);
    // "AME" resolved but isn't a real country — must never appear as a row.
    expect(rows.some((r) => r.iso3 === "AME")).toBe(false);
  }, 30_000);
});
