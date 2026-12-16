import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { FredClient } from "../src/fred/client.js";
import { DEFAULT_CORPUS_RULES } from "../src/fred/normalize.js";
import { FRED_COPYRIGHT_TAG, FRED_PREAPPROVAL_TAG } from "../src/fred/types.js";
import { FRED_PROVIDER_ID } from "../src/provider.js";
import { indicators } from "../src/schema.js";
import { syncFredCatalog } from "../src/sync/fred-catalog.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function seriesRow(overrides: Partial<Record<string, unknown>> & { id: string }) {
  return {
    id: overrides.id,
    realtime_start: "2026-08-20",
    realtime_end: "2026-08-20",
    title: overrides.title ?? overrides.id,
    observation_start: "1990-01-01",
    observation_end: "2026-01-01",
    frequency: "Monthly",
    frequency_short: overrides.frequency_short ?? "M",
    units: overrides.units ?? "Percent",
    units_short: "%",
    seasonal_adjustment: "Not Seasonally Adjusted",
    seasonal_adjustment_short: "NSA",
    last_updated: "2026-08-20",
    popularity: overrides.popularity ?? 50,
  };
}

function tag(name: string, groupId: string) {
  return { name, group_id: groupId, popularity: 0, series_count: 0 };
}

/**
 * `rateCapacity` set high enough to never throttle (Gate 3 review follow-up,
 * 2026-08-21): `syncFredCatalog` now confirms the real, full geography table
 * (~189 entries) via one targeted request per tag (`fetchLiveGeoTags`,
 * immune to the pagination-drop bug a whole-vocabulary walk had) instead of
 * a single walk call. Against the real FRED API that's a small, worthwhile
 * cost inside an 80-minute sync. Against this suite's mocked fetch — zero
 * real network, but still routed through the SAME real, wall-clock
 * RateLimiter (`FredClient`'s default 110/min) — it made every test here
 * exceed its 20s timeout waiting on artificial pacing that exists to
 * protect an API this suite never actually calls.
 */
function testFredClient(opts: { apiKey: string; fetchImpl: typeof fetch }) {
  return new FredClient({ ...opts, rateCapacity: 100_000 });
}

/**
 * A small fake FRED catalog, exercised with zero network access. Mirrors
 * integration.test.ts's approach for the WB side (a stubbed fetch replaying
 * fixed responses by path/param) rather than a recorded fixture, because
 * there is no FRED_API_KEY available to record one against — this suite is
 * therefore verified logic-level only; the live acceptance criteria (Gate 2
 * review, 2026-08-21: real end-to-end run, FPCPITOTLZGIND spot-check, WB
 * queries unchanged) remain open until that secret exists.
 */
function makeFredFetch(seriesTagsCalls: string[]): typeof fetch {
  const releases = [
    {
      id: 101,
      realtime_start: "2026-08-20",
      realtime_end: "2026-08-20",
      name: "Employment Situation",
    },
    {
      id: 234,
      realtime_start: "2026-08-20",
      realtime_end: "2026-08-20",
      name: "World Development Indicators",
    },
  ];

  const releaseSeries: Record<number, ReturnType<typeof seriesRow>[]> = {
    101: [
      seriesRow({ id: "UNRATE", title: "Unemployment Rate", popularity: 90 }),
      // Below minPopularity (10) — must never reach a /series/tags call.
      seriesRow({ id: "LOWPOP", title: "Obscure series", popularity: 2 }),
    ],
    234: [
      // The brief's own dedup-signal spot-check: release 234, upstream World Bank.
      seriesRow({
        id: "FPCPITOTLZGIND",
        title: "Inflation, consumer prices (annual %) - India",
        popularity: 40,
        frequency_short: "A",
      }),
      // Carries an unmapped geo tag — must surface in unmappedGeoTags.
      seriesRow({ id: "UNMAPPED_GEO", title: "Some regional series", popularity: 30 }),
      // Carries two distinct mapped countries — must resolve to no geography.
      seriesRow({ id: "BILATERAL", title: "US-India trade", popularity: 25 }),
    ],
  };

  const seriesTags: Record<string, ReturnType<typeof tag>[]> = {
    // Carries a licence tag (Gate 5) — the other three fixtures carry none,
    // so they exercise the "unrestricted" (no cc tag) branch of fredLicence().
    UNRATE: [
      tag("usa", "geo"),
      tag("nation", "geot"),
      tag("unemployment", "gen"),
      tag(FRED_COPYRIGHT_TAG, "cc"),
    ],
    FPCPITOTLZGIND: [tag("india", "geo"), tag("nation", "geot"), tag("inflation", "gen")],
    UNMAPPED_GEO: [tag("atlantis", "geo"), tag("nation", "geot")],
    BILATERAL: [tag("usa", "geo"), tag("india", "geo"), tag("nation", "geot")],
  };

  const releaseSources: Record<
    number,
    { id: number; realtime_start: string; realtime_end: string; name: string }[]
  > = {
    101: [
      { id: 1, realtime_start: "x", realtime_end: "x", name: "U.S. Bureau of Labor Statistics" },
    ],
    234: [{ id: 2, realtime_start: "x", realtime_end: "x", name: "World Bank" }],
  };

  // Live geo-tag vocabulary deliberately omits "china" — present in the
  // production table (geography.ts) but never used by any series here —
  // to exercise droppedGeoTableEntries without needing a China-tagged
  // fixture series.
  const liveGeoTags = [
    tag("usa", "geo"),
    tag("india", "geo"),
    tag("georgia", "geo"),
    tag("korea", "geo"),
  ];

  return (async (input: string | URL) => {
    const url = new URL(input.toString());
    if (url.pathname === "/fred/releases") {
      return jsonResponse({ count: releases.length, offset: 0, limit: 1000, releases });
    }
    if (url.pathname === "/fred/release/series") {
      const releaseId = Number(url.searchParams.get("release_id"));
      const seriess = releaseSeries[releaseId] ?? [];
      return jsonResponse({
        realtime_start: "x",
        realtime_end: "x",
        count: seriess.length,
        offset: 0,
        limit: 1000,
        seriess,
      });
    }
    if (url.pathname === "/fred/release/sources") {
      // Not paginated — no count/offset/limit (Gate 2 review follow-up,
      // 2026-08-21: matches the real, non-paginated response shape).
      const releaseId = Number(url.searchParams.get("release_id"));
      const sources = releaseSources[releaseId] ?? [];
      return jsonResponse({ realtime_start: "x", realtime_end: "x", sources });
    }
    if (url.pathname === "/fred/series/tags") {
      const seriesId = url.searchParams.get("series_id")!;
      seriesTagsCalls.push(seriesId);
      const tags = seriesTags[seriesId] ?? [];
      return jsonResponse({ count: tags.length, offset: 0, limit: 1000, tags });
    }
    if (url.pathname === "/fred/tags") {
      return jsonResponse({ count: liveGeoTags.length, offset: 0, limit: 1000, tags: liveGeoTags });
    }
    throw new Error(`no fixture stubbed for ${url.pathname}`);
  }) as typeof fetch;
}

describe.runIf(RUN_DB_TESTS)("syncFredCatalog (Gate 2)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("admits eligible series, skips low-popularity ones without fetching their tags, and reports geography health", async () => {
    const seriesTagsCalls: string[] = [];
    const fred = testFredClient({ apiKey: "test-key", fetchImpl: makeFredFetch(seriesTagsCalls) });

    const result = await syncFredCatalog(db, fred);

    expect(result.releaseCount).toBe(2);
    // 5 series across both releases; LOWPOP (popularity 2) is filtered out
    // before it counts as a candidate or costs a /series/tags call.
    expect(result.candidateCount).toBe(4);
    expect(result.admittedCount).toBe(4);
    expect(seriesTagsCalls).not.toContain("LOWPOP");
    expect(seriesTagsCalls).toContain("UNRATE");

    expect(result.droppedGeoTableEntries).toContain("china");
    expect(result.unmappedGeoTags).toEqual([{ tag: "atlantis", count: 1 }]);
  });

  it("populates provider_id/dataset_id/upstream_source_name/dimensions correctly, matching the brief's dedup spot-check", async () => {
    const [row] = await db
      .select({
        providerId: indicators.providerId,
        datasetId: indicators.datasetId,
        upstreamSourceName: indicators.upstreamSourceName,
        dimensions: indicators.dimensions,
        nativeFrequency: indicators.nativeFrequency,
        licence: indicators.licence,
      })
      .from(indicators)
      .where(eq(indicators.code, "FPCPITOTLZGIND"));

    expect(row?.providerId).toBe(FRED_PROVIDER_ID);
    expect(row?.datasetId).toBe("234"); // the FRED release id, not a synthetic "fred" constant
    expect(row?.upstreamSourceName).toBe("World Bank");
    expect(row?.dimensions).toEqual({ iso3: "IND" });
    expect(row?.nativeFrequency).toBe("A");
    // No cc-group tag in this fixture's tags — the unrestricted branch.
    expect(row?.licence).toBe("unrestricted");
  });

  it("populates licence from the same /series/tags call geography already reads (Gate 5, no extra request)", async () => {
    const [row] = await db
      .select({ licence: indicators.licence })
      .from(indicators)
      .where(eq(indicators.code, "UNRATE"));
    expect(row?.licence).toBe("citation-required");
  });

  it("resolves geography to null (not a guess) for a series carrying two distinct mapped countries", async () => {
    const [row] = await db
      .select({ dimensions: indicators.dimensions })
      .from(indicators)
      .where(eq(indicators.code, "BILATERAL"));
    expect(row?.dimensions).toEqual({});
  });

  it("is idempotent: re-running changes no row counts", async () => {
    const before = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(indicators)
      .where(eq(indicators.providerId, FRED_PROVIDER_ID));

    const fred = testFredClient({ apiKey: "test-key", fetchImpl: makeFredFetch([]) });
    await syncFredCatalog(db, fred);

    const after = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(indicators)
      .where(eq(indicators.providerId, FRED_PROVIDER_ID));
    expect(after[0]?.count).toBe(before[0]?.count);
  });

  it("skipReleaseIds resumes without re-processing a completed release, and onReleaseComplete fires only for the ones actually run", async () => {
    const fred = testFredClient({ apiKey: "test-key", fetchImpl: makeFredFetch([]) });
    const completed: number[] = [];

    const result = await syncFredCatalog(db, fred, {
      skipReleaseIds: new Set([101]),
      onReleaseComplete: (r) => completed.push(r.releaseId),
    });

    expect(completed).toEqual([234]);
    expect(result.releaseCount).toBe(2); // total in the catalog, skipped or not
    expect(result.candidateCount).toBe(3); // only release 234's 3 candidates
  });

  it("fetches series tags with real concurrency, not one request at a time (review follow-up, 2026-08-21)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const seriesTagsCalls: string[] = [];
    const trackedFetch: typeof fetch = async (input, init) => {
      const url = new URL(input.toString());
      if (url.pathname === "/fred/series/tags") {
        seriesTagsCalls.push(url.searchParams.get("series_id")!);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 20)); // hold the slot open
        inFlight--;
      }
      return makeFredFetch([])(input, init);
    };
    const fred = testFredClient({ apiKey: "test-key", fetchImpl: trackedFetch });

    await syncFredCatalog(db, fred, { concurrency: 5 });

    expect(seriesTagsCalls.length).toBeGreaterThan(1);
    expect(maxInFlight).toBeGreaterThan(1);
  });
});

describe.runIf(RUN_DB_TESTS)(
  "syncFredCatalog — excludes pre-approval-required (Joshua's ruling, 2026-08-24)",
  () => {
    const { db, pool } = createDb(TEST_DATABASE_URL);

    beforeAll(async () => {
      await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    });

    afterAll(async () => {
      await pool.end();
    });

    function makePreapprovalFredFetch(): typeof fetch {
      const releases = [{ id: 999, realtime_start: "x", realtime_end: "x", name: "Test Release" }];
      const releaseSeries = [
        seriesRow({ id: "PREAPPROVAL_SERIES", title: "Restricted Index", popularity: 90 }),
        seriesRow({ id: "NORMAL_SERIES", title: "Ordinary Series", popularity: 90 }),
      ];
      const seriesTags: Record<string, ReturnType<typeof tag>[]> = {
        PREAPPROVAL_SERIES: [tag(FRED_PREAPPROVAL_TAG, "cc")],
        NORMAL_SERIES: [],
      };
      return (async (input: string | URL) => {
        const url = new URL(input.toString());
        if (url.pathname === "/fred/releases") {
          return jsonResponse({ count: releases.length, offset: 0, limit: 1000, releases });
        }
        if (url.pathname === "/fred/release/series") {
          return jsonResponse({
            realtime_start: "x",
            realtime_end: "x",
            count: releaseSeries.length,
            offset: 0,
            limit: 1000,
            seriess: releaseSeries,
          });
        }
        if (url.pathname === "/fred/release/sources") {
          return jsonResponse({ realtime_start: "x", realtime_end: "x", sources: [] });
        }
        if (url.pathname === "/fred/series/tags") {
          const seriesId = url.searchParams.get("series_id")!;
          const tags = seriesTags[seriesId] ?? [];
          return jsonResponse({ count: tags.length, offset: 0, limit: 1000, tags });
        }
        if (url.pathname === "/fred/tags") {
          return jsonResponse({ count: 0, offset: 0, limit: 1000, tags: [] });
        }
        throw new Error(`no fixture stubbed for ${url.pathname}`);
      }) as typeof fetch;
    }

    it("never admits a pre-approval-required series under default rules", async () => {
      const fred = testFredClient({ apiKey: "test-key", fetchImpl: makePreapprovalFredFetch() });
      const result = await syncFredCatalog(db, fred);

      expect(result.admittedCount).toBe(1); // NORMAL_SERIES only
      expect(result.archivedCount).toBe(0); // nothing pre-existing to archive

      const rows = await db
        .select({ code: indicators.code })
        .from(indicators)
        .where(eq(indicators.providerId, FRED_PROVIDER_ID));
      const codes = rows.map((r) => r.code);
      expect(codes).not.toContain("PREAPPROVAL_SERIES");
      expect(codes).toContain("NORMAL_SERIES");
    });

    it("archives (never deletes) a previously-admitted series once the exclusion applies, and reports the count", async () => {
      // Simulate the pre-ruling state: admit PREAPPROVAL_SERIES directly, as
      // if it had been synced before excludePreApprovalRequired existed.
      const laxFred = testFredClient({ apiKey: "test-key", fetchImpl: makePreapprovalFredFetch() });
      await syncFredCatalog(db, laxFred, {
        rules: { ...DEFAULT_CORPUS_RULES, excludePreApprovalRequired: false },
      });

      const [beforeRow] = await db
        .select({ isArchived: indicators.isArchived, licence: indicators.licence })
        .from(indicators)
        .where(eq(indicators.code, "PREAPPROVAL_SERIES"));
      expect(beforeRow?.isArchived).toBe(false);
      expect(beforeRow?.licence).toBe("pre-approval-required");

      // Re-run with the real default rules — the ruling taking effect.
      const strictFred = testFredClient({
        apiKey: "test-key",
        fetchImpl: makePreapprovalFredFetch(),
      });
      const result = await syncFredCatalog(db, strictFred);

      expect(result.archivedCount).toBe(1);
      expect(result.admittedCount).toBe(1); // NORMAL_SERIES, re-upserted

      const [afterRow] = await db
        .select({ isArchived: indicators.isArchived })
        .from(indicators)
        .where(eq(indicators.code, "PREAPPROVAL_SERIES"));
      expect(afterRow).toBeDefined(); // still exists — archived, not deleted
      expect(afterRow?.isArchived).toBe(true);
    });
  }
);
