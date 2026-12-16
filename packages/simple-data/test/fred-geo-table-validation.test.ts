import { describe, expect, it } from "vitest";
import { FredClient } from "../src/fred/client.js";
import {
  auditNeverMapGeoTags,
  validateGeoTableAgainstIso3Suffixes,
} from "../src/fred/geo-table-validation.js";

/**
 * Live-network validation of the geography table (Gate 2 review, 2026-08-21)
 * — this is exactly the check that would have caught `georgia` (a false
 * "unambiguous" entry) and confirmed `congo` (a superset, correctly left
 * unmapped) automatically instead of by manually reading web pages. Gated on
 * a real FRED_API_KEY, same posture as the DB-backed suite's TEST_DATABASE_URL
 * gate: skips quietly with no key present (this package's CI job does not
 * set one — Secret Manager provisioning is a deploy-gate concern, not this
 * package's), runs for real whenever a key is available.
 */
const RUN_LIVE_FRED_TESTS =
  typeof process.env.FRED_API_KEY === "string" && process.env.FRED_API_KEY.length > 0;

describe.runIf(RUN_LIVE_FRED_TESTS)("geography table validation (live FRED)", () => {
  // ~65 entries, one sequential /tags/series call each, paced under FRED's
  // 120/min ceiling. 600s was too tight once the table grew past ~62
  // entries (timed out live, 2026-08-21) — some entries (e.g. "puerto rico",
  // 962 total series) take longer to page through than most.
  it("every mapped table entry is a real tag, and its nation-scoped series agree with its claimed ISO3 where the id carries a recognisable code", async () => {
    const fred = new FredClient({ apiKey: process.env.FRED_API_KEY! });
    const result = await validateGeoTableAgainstIso3Suffixes(fred);

    if (result.notFoundInLiveVocabulary.length > 0) {
      console.error(
        "table entries that are not real live FRED tags:",
        result.notFoundInLiveVocabulary
      );
    }
    expect(result.notFoundInLiveVocabulary).toEqual([]);

    if (result.mismatches.length > 0) {
      console.error("geography table mismatches:", result.mismatches);
    }
    expect(result.mismatches).toEqual([]);

    const skipped = result.entries.filter((e) => e.skipped).map((e) => e.tag);
    console.log(
      `geo table validation: ${result.entries.length} entries checked, ` +
        `${skipped.length} had no id-code signal: ${skipped.join(", ")}`
    );
  }, 900_000);

  it("never-map tags are backed by real evidence — a same-type superset (>1 ISO3 code) or a cross-type collision (covers non-national geography)", async () => {
    const fred = new FredClient({ apiKey: process.env.FRED_API_KEY! });
    const audit = await auditNeverMapGeoTags(fred);
    console.log("never-map tag audit:", audit);

    for (const entry of audit) {
      const backed = entry.distinctIso3Codes.length > 1 || entry.coversNonNationalGeography;
      expect(
        backed,
        `"${entry.tag}" showed neither a multi-country superset (codes: ${entry.distinctIso3Codes.join(", ") || "none"}) ` +
          `nor non-national contamination (bare=${entry.bareSeriesCount}, nation-scoped=${entry.nationScopedSeriesCount}) — it may actually be safe to map`
      ).toBe(true);
    }
  }, 120_000);
});
