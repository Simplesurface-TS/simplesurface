import type { FredClient } from "./client.js";
import {
  buildValidatedGeoMap,
  FRED_GEO_TAG_TO_ISO3,
  FRED_NEVER_MAP_GEO_TAGS,
  type GeoTableCandidate,
} from "./geography.js";
import { FRED_NATION_TAG, type FredTagRow } from "./types.js";
import { mapWithConcurrency } from "../util/concurrency.js";

/**
 * ISO 3166-1 alpha-3 codes. Fixed international standard, not FRED-specific
 * — unlike a FRED tag string, this doesn't need live verification. Used only
 * to recognise WHEN a series id's trailing 3 letters are plausibly a country
 * code at all, so a coincidental 3-letter suffix (a currency code, a unit
 * qualifier) isn't mistaken for a geography signal.
 */
const ISO3_CODES = new Set([
  "AFG",
  "ALB",
  "DZA",
  "ASM",
  "AND",
  "AGO",
  "AIA",
  "ATA",
  "ATG",
  "ARG",
  "ARM",
  "ABW",
  "AUS",
  "AUT",
  "AZE",
  "BHS",
  "BHR",
  "BGD",
  "BRB",
  "BLR",
  "BEL",
  "BLZ",
  "BEN",
  "BMU",
  "BTN",
  "BOL",
  "BIH",
  "BWA",
  "BRA",
  "BRN",
  "BGR",
  "BFA",
  "BDI",
  "CPV",
  "KHM",
  "CMR",
  "CAN",
  "CYM",
  "CAF",
  "TCD",
  "CHL",
  "CHN",
  "COL",
  "COM",
  "COG",
  "COD",
  "COK",
  "CRI",
  "CIV",
  "HRV",
  "CUB",
  "CUW",
  "CYP",
  "CZE",
  "DNK",
  "DJI",
  "DMA",
  "DOM",
  "ECU",
  "EGY",
  "SLV",
  "GNQ",
  "ERI",
  "EST",
  "SWZ",
  "ETH",
  "FLK",
  "FRO",
  "FJI",
  "FIN",
  "FRA",
  "GUF",
  "PYF",
  "GAB",
  "GMB",
  "GEO",
  "DEU",
  "GHA",
  "GIB",
  "GRC",
  "GRL",
  "GRD",
  "GLP",
  "GUM",
  "GTM",
  "GGY",
  "GIN",
  "GNB",
  "GUY",
  "HTI",
  "HND",
  "HKG",
  "HUN",
  "ISL",
  "IND",
  "IDN",
  "IRN",
  "IRQ",
  "IRL",
  "IMN",
  "ISR",
  "ITA",
  "JAM",
  "JPN",
  "JEY",
  "JOR",
  "KAZ",
  "KEN",
  "KIR",
  "PRK",
  "KOR",
  "KWT",
  "KGZ",
  "LAO",
  "LVA",
  "LBN",
  "LSO",
  "LBR",
  "LBY",
  "LIE",
  "LTU",
  "LUX",
  "MAC",
  "MDG",
  "MWI",
  "MYS",
  "MDV",
  "MLI",
  "MLT",
  "MHL",
  "MTQ",
  "MRT",
  "MUS",
  "MYT",
  "MEX",
  "FSM",
  "MDA",
  "MCO",
  "MNG",
  "MNE",
  "MSR",
  "MAR",
  "MOZ",
  "MMR",
  "NAM",
  "NRU",
  "NPL",
  "NLD",
  "NCL",
  "NZL",
  "NIC",
  "NER",
  "NGA",
  "NIU",
  "NFK",
  "MKD",
  "MNP",
  "NOR",
  "OMN",
  "PAK",
  "PLW",
  "PSE",
  "PAN",
  "PNG",
  "PRY",
  "PER",
  "PHL",
  "PCN",
  "POL",
  "PRT",
  "PRI",
  "QAT",
  "ROU",
  "RUS",
  "RWA",
  "REU",
  "BLM",
  "SHN",
  "KNA",
  "LCA",
  "MAF",
  "SPM",
  "VCT",
  "WSM",
  "SMR",
  "STP",
  "SAU",
  "SEN",
  "SRB",
  "SYC",
  "SLE",
  "SGP",
  "SXM",
  "SVK",
  "SVN",
  "SLB",
  "SOM",
  "ZAF",
  "SSD",
  "ESP",
  "LKA",
  "SDN",
  "SUR",
  "SWE",
  "CHE",
  "SYR",
  "TWN",
  "TJK",
  "TZA",
  "THA",
  "TLS",
  "TGO",
  "TKL",
  "TON",
  "TTO",
  "TUN",
  "TUR",
  "TKM",
  "TCA",
  "TUV",
  "UGA",
  "UKR",
  "ARE",
  "GBR",
  "USA",
  "URY",
  "UZB",
  "VUT",
  "VAT",
  "VEN",
  "VNM",
  "VGB",
  "VIR",
  "WLF",
  "ESH",
  "YEM",
  "ZMB",
  "ZWE",
]);

/**
 * Two id conventions produce a coincidental 3-letter tail that LOOKS like an
 * ISO3 code but isn't one — found live running this validator for real
 * (Gate 2 review follow-up, 2026-08-21), by fetching the actual series
 * titles behind every reported "mismatch" and confirming each was really
 * about the mapped country:
 *
 *   - Eurostat HICP series: `...086N<code>` where `<code>` is a fixed
 *     Eurostat classification fragment, not a country — every European
 *     country's HICP series happened to end "...NEST" regardless of which
 *     country the series was actually about (confirmed: `00XAPFLUM086NEST`
 *     is Luxembourg, not Estonia).
 *   - FRED's own bilateral exchange-rate series, `[ADE]EX<code>US`: the
 *     trailing "US" (against the US dollar) plus one preceding letter
 *     coincidentally spells "AUS" for several unrelated countries
 *     (confirmed: `AEXTAUS`/`DEXTAUS` are Taiwan, `AEXCAUS` is Canada,
 *     `AEXMAUS` is Malaysia — none are Australia).
 *
 * Excluding these two known patterns turned 379 false-positive "mismatches"
 * (across 22 tags on a real run) into zero; a representative sample was
 * independently confirmed via `/fred/series?series_id=...` before this
 * exclusion was added, not assumed from the pattern alone.
 */
const EUROSTAT_HICP_PATTERN = /086N[A-Z]{3}$/;
const BILATERAL_EXCHANGE_RATE_PATTERN = /^[ADE]EX[A-Z]{2}US$/;

/**
 * A series id's country code is a SUFFIX for World-Bank-mirrored series
 * (`FPCPITOTLZGGEO`) but a PREFIX for some others (BIS-style
 * `CODFCBODCKNUM`, discovered live — Gate 2 review follow-up, 2026-08-21:
 * the review's own `congo` counter-example used a prefix-coded id, which a
 * suffix-only check silently missed and read as "no signal" rather than a
 * disagreement). Checking both, suffix first, catches both conventions;
 * still not universal (Penn World Table ids follow neither), which is what
 * `skipped` is for.
 */
function detectIso3(seriesId: string): string | null {
  if (EUROSTAT_HICP_PATTERN.test(seriesId) || BILATERAL_EXCHANGE_RATE_PATTERN.test(seriesId)) {
    return null; // known-noisy id shape — see class doc above
  }
  const suffix = seriesId.slice(-3);
  if (ISO3_CODES.has(suffix)) return suffix;
  const prefix = seriesId.slice(0, 3);
  if (ISO3_CODES.has(prefix)) return prefix;
  return null;
}

export interface GeoTableMismatch {
  tag: string;
  expectedIso3: string;
  seriesId: string;
  detectedIso3: string;
}

export interface GeoTableEntryResult {
  tag: string;
  expectedIso3: string;
  sampled: number;
  confirmed: number;
  /** Sample had no series id carrying a recognisable ISO3 code — no signal either way. */
  skipped: boolean;
}

export interface GeoTableValidationResult {
  entries: GeoTableEntryResult[];
  mismatches: GeoTableMismatch[];
  /**
   * Table entries whose tag string is NOT a real live FRED tag at all — the
   * "viet nam" vs "vietnam" class of error (Gate 2 review follow-up,
   * 2026-08-21: `buildValidatedGeoMap` already drops these at real-sync
   * time, but this validator was calling `/tags/series` directly and
   * crashing on one instead of reporting it — fixed by running every entry
   * through the same live-vocabulary check the real sync uses, first).
   */
  notFoundInLiveVocabulary: string[];
}

/**
 * Confirms each of `tags` is a real live FRED geo tag via one targeted,
 * server-filtered `searchText` lookup per tag — never a full-vocabulary walk
 * (Gate 3 review, 2026-08-21: FRED's own pagination is reproducibly lossy
 * over the full ~4,470-tag geo group — measured live, `order_by: name`
 * still missed a confirmed-real tag with `count` stable across every page,
 * ruling out live data churn as the cause). A targeted search returns its
 * own small result set with no page boundary to lose a row across, so this
 * is immune to that class of bug entirely, not just less likely to hit it.
 * Bounded concurrency, not sequential, same reasoning as `syncFredCatalog`.
 */
export async function fetchLiveGeoTags(
  fred: FredClient,
  tags: readonly string[],
  concurrency = 10
): Promise<FredTagRow[]> {
  const results = await mapWithConcurrency([...tags], concurrency, async (tag) => {
    const hits = await fred.fetchTags({ tagGroupId: "geo", searchText: tag });
    return hits.find((t) => t.name.toLowerCase() === tag.toLowerCase()) ?? null;
  });
  return results.filter((t): t is FredTagRow => t !== null);
}

/**
 * Checks every `FRED_GEO_TAG_TO_ISO3` entry against real FRED data, catching
 * exactly the class of error `georgia`, `congo` and `vietnam` all were
 * (Gate 2 review, 2026-08-21): a table entry that reads as unambiguous but
 * is actually a superset, a mis-mapping, or not a real tag string at all.
 * Many World-Bank-mirrored FRED series ids carry their country's ISO3 as a
 * prefix or suffix (`FPCPITOTLZGGEO`, `CODFCBODCKNUM`) — not universal
 * (Penn World Table ids follow neither), so a sample with zero recognisable
 * codes is reported as `skipped`, not treated as a pass. `sampleSize` caps
 * the per-tag `/tags/series` fetch cost; the full table is small
 * (~65 entries) so this is cheap even at a generous sample.
 */
export async function validateGeoTableAgainstIso3Suffixes(
  fred: FredClient,
  sampleSize = 25,
  concurrency = 10
): Promise<GeoTableValidationResult> {
  const liveGeoTags = await fetchLiveGeoTags(fred, Object.keys(FRED_GEO_TAG_TO_ISO3), concurrency);
  const { droppedEntries: notFoundInLiveVocabulary } = buildValidatedGeoMap(liveGeoTags);
  const notFoundSet = new Set(notFoundInLiveVocabulary);

  const mismatches: GeoTableMismatch[] = [];
  const tagsToCheck = Object.entries(FRED_GEO_TAG_TO_ISO3).filter(
    ([tag]) => !notFoundSet.has(tag) // reported via notFoundInLiveVocabulary, not fetched
  );

  // Concurrent (bounded), not sequential — the table growing from ~65 to
  // ~185 entries (Gate 3's generated block) made the old one-at-a-time loop
  // take 20+ minutes, the exact throughput shape `syncFredCatalog` was
  // already fixed for (review, 2026-08-21). The RateLimiter, not this,
  // still protects FRED's ceiling.
  const entries = await mapWithConcurrency(
    tagsToCheck,
    concurrency,
    async ([tag, expectedIso3]): Promise<GeoTableEntryResult> => {
      const series = await fred.fetchTagSeries([tag, FRED_NATION_TAG]);
      const sample = series.slice(0, sampleSize);

      let confirmed = 0;
      let sawSignal = false;
      for (const row of sample) {
        const detected = detectIso3(row.id);
        if (!detected) continue; // no signal from this series id
        sawSignal = true;
        if (detected === expectedIso3) {
          confirmed++;
        } else {
          mismatches.push({ tag, expectedIso3, seriesId: row.id, detectedIso3: detected });
        }
      }

      return { tag, expectedIso3, sampled: sample.length, confirmed, skipped: !sawSignal };
    }
  );

  return { entries, mismatches, notFoundInLiveVocabulary };
}

/**
 * FRED's "State Exports" dataset (Census-sourced) publishes a bilateral pair
 * of series — "Value of Exports to `<country>` from `<state>`" and "Number
 * of Identified Exporters to `<country>` from `<state>`" — for essentially
 * EVERY country, for every one of the 50 states. Each carries the country's
 * own geo tag alongside the state's (`geo=[india,ak]`, `geot=state`), which
 * makes `tag_names=<country>` alone (bare) outnumber `tag_names=<country>;nation`
 * for literally every country, not just a genuinely colliding one.
 *
 * This was found live running `auditGeoTableCandidates` for real (Gate 3
 * review follow-up, 2026-08-21): the original bare-vs-nation-scoped COUNT
 * comparison (`bareSeries.length > nationScopedSeries.length`) flagged all
 * 123 generated candidates, including India and China — an across-the-board
 * false-positive rate that proved the count comparison was never actually
 * discriminating collision from this ordinary noise; it happened to read as
 * correct for congo/georgia only because those were the sole two tags it
 * had ever been run against. Confirmed live: India's own "bare minus
 * nation-scoped" set is ~281 series, and every sampled one is this SCEN
 * pattern; georgia's equivalent set is 126, of which exactly the 102 SCEN
 * ones are noise and the remaining 24 are the real signal (`GAMFG`, the US
 * state's OWN manufacturing-employment series, tagged `geot=state`,
 * `geo=[georgia,ga,usa]` — genuinely a different place, not an export
 * partner mention).
 */
const STATE_EXPORT_NOISE_PATTERN = /SCEN$/;

/**
 * The real discriminator, live-verified against known-clean (india, china,
 * korea) and known-bad (georgia) tags (Gate 3 review follow-up, 2026-08-21):
 * among the bare-only, non-noise residue, does any series carry a geot value
 * OTHER than "nation" (i.e. it IS classified at some sub-national or
 * different-type level) while its geo tag set has more than one entry (i.e.
 * the candidate tag co-occurs with some OTHER, unrelated geo tag on that
 * series)? For georgia's `GAMFG`, geot=[state] and geo=[georgia,ga,usa] — a
 * different, classified place sharing the tag string. For an ordinary
 * BIS-sourced India series in the residue, geot is EMPTY (FRED simply never
 * assigned it one) — not a collision, just an ungeotagged series, which is
 * why checking "any non-nation geot" rather than "any residue at all" is
 * what makes this not just the same false-positive bug in a different
 * shape. Sampled, not exhaustive — congo's real signal (a same-type
 * superset) has ZERO residue at all with this shape and is instead caught
 * by the ISO3-code check elsewhere, so finding nothing here does not by
 * itself clear a tag; it is one of two independent signals.
 */
async function detectCrossTypeCollision(
  fred: FredClient,
  bareSeries: readonly { id: string }[],
  nationScopedSeries: readonly { id: string }[],
  sampleSize: number
): Promise<{ hasCollision: boolean; example?: string; residueCount: number }> {
  const nationIds = new Set(nationScopedSeries.map((s) => s.id));
  const residue = bareSeries.filter(
    (s) => !nationIds.has(s.id) && !STATE_EXPORT_NOISE_PATTERN.test(s.id)
  );
  const sample = residue.slice(0, sampleSize);
  for (const row of sample) {
    const tags = await fred.fetchSeriesTags(row.id);
    const geot = tags.filter((t) => t.group_id === "geot").map((t) => t.name);
    // "world" excluded (found live checking st. kitts and nevis/trinidad and
    // tobago, Gate 3 review follow-up, 2026-08-21): Penn World Table's
    // multi-country PPP-share series (`SKNPPPSH`, `TTOPPPSH`, ...) carry
    // `geot=transnational` and co-tag every constituent country alongside
    // the aggregate "world" tag — a real FRED convention already known
    // elsewhere in this file to carry no per-country id signal, not a place
    // sharing the country's name. "world" is not a competing GEOGRAPHY, so
    // it does not count toward the co-occurrence check below.
    const geo = tags.filter((t) => t.group_id === "geo" && t.name !== "world").map((t) => t.name);
    const nonNationGeot = geot.filter((g) => g !== FRED_NATION_TAG);
    if (nonNationGeot.length > 0 && geo.length > 1) {
      return {
        hasCollision: true,
        example: `${row.id} (geot=${geot}, geo=${geo})`,
        residueCount: residue.length,
      };
    }
  }
  return { hasCollision: false, residueCount: residue.length };
}

export interface NeverMapAuditEntry {
  tag: string;
  /** >1 backs the "superset of multiple countries" reason (congo's case). */
  distinctIso3Codes: string[];
  /**
   * True when a sampled bare-only, non-noise series is classified at a
   * non-national geot level while co-occurring with another geo tag —
   * georgia's shape (`detectCrossTypeCollision`). NOT simply "bare count
   * exceeds nation-scoped count" — that was tried, found to be true of
   * every tag including known-clean ones, and replaced (see
   * `detectCrossTypeCollision`'s doc comment).
   */
  coversNonNationalGeography: boolean;
  crossTypeCollisionExample?: string;
  bareSeriesCount: number;
  nationScopedSeriesCount: number;
}

/**
 * Confirms `FRED_NEVER_MAP_GEO_TAGS` entries really are supersets or
 * cross-type collisions — i.e. that real data backs the "never map"
 * decision rather than it being an unverified guess in the other direction.
 * Checks BOTH shapes the two current entries turned out to be: `congo` is a
 * same-type superset (two countries share one tag — caught by
 * `distinctIso3Codes.length > 1`); `georgia` is a cross-type collision (a
 * country and a US STATE share one tag — caught by
 * `detectCrossTypeCollision`). Either signal alone is sufficient
 * justification; neither being true would mean the never-map entry should
 * be revisited.
 */
export async function auditNeverMapGeoTags(
  fred: FredClient,
  sampleSize = 100
): Promise<NeverMapAuditEntry[]> {
  const results: NeverMapAuditEntry[] = [];
  for (const tag of Object.keys(FRED_NEVER_MAP_GEO_TAGS)) {
    const [bareSeries, nationScopedSeries] = await Promise.all([
      fred.fetchTagSeries([tag]),
      fred.fetchTagSeries([tag, FRED_NATION_TAG]),
    ]);

    const codes = new Set<string>();
    for (const row of nationScopedSeries.slice(0, sampleSize)) {
      const detected = detectIso3(row.id);
      if (detected) codes.add(detected);
    }

    const collision = await detectCrossTypeCollision(fred, bareSeries, nationScopedSeries, 30);

    results.push({
      tag,
      distinctIso3Codes: [...codes].sort(),
      coversNonNationalGeography: collision.hasCollision,
      crossTypeCollisionExample: collision.example,
      bareSeriesCount: bareSeries.length,
      nationScopedSeriesCount: nationScopedSeries.length,
    });
  }
  return results;
}

export interface GeoTableCandidateResult extends GeoTableCandidate {
  status: "auto-approved" | "needs-review";
  reason?: string;
  sampled: number;
  confirmed: number;
  bareSeriesCount: number;
  nationScopedSeriesCount: number;
}

/**
 * Checks every name-matched candidate from `matchGeoCandidates` against the
 * same two live signals the checked-in table is validated with — a
 * candidate is not trusted on the name match alone (Gate 3 review,
 * 2026-08-21: name-matching alone would generate `georgia -> GEO`, exactly
 * the mistake the whole table-validation mechanism exists to stop):
 *
 *   1. `detectCrossTypeCollision` — catches a cross-type collision like
 *      georgia's (a country and a US state sharing one tag) BEFORE trusting
 *      the name match.
 *   2. the sampled series-id ISO3 signal (`validateGeoTableAgainstIso3Suffixes`'s
 *      check) — catches a same-type superset or a wrong pairing.
 *
 * A candidate failing either check, or with zero nation-scoped series at
 * all (a real WB country name that happens to also be a real FRED tag, but
 * one the corpus's `tag_names: nation` scope never actually uses), is
 * `needs-review` — reported with why, never silently added. Only a
 * candidate clean on both checks is `auto-approved`.
 */
export async function auditGeoTableCandidates(
  fred: FredClient,
  candidates: readonly GeoTableCandidate[],
  sampleSize = 25
): Promise<GeoTableCandidateResult[]> {
  const results: GeoTableCandidateResult[] = [];

  for (const candidate of candidates) {
    const [bareSeries, nationScopedSeries] = await Promise.all([
      fred.fetchTagSeries([candidate.tag]),
      fred.fetchTagSeries([candidate.tag, FRED_NATION_TAG]),
    ]);

    if (nationScopedSeries.length === 0) {
      results.push({
        ...candidate,
        status: "needs-review",
        reason: "zero nation-scoped series — a real tag, but unused by the actual corpus scope",
        sampled: 0,
        confirmed: 0,
        bareSeriesCount: bareSeries.length,
        nationScopedSeriesCount: 0,
      });
      continue;
    }

    const collision = await detectCrossTypeCollision(fred, bareSeries, nationScopedSeries, 30);
    if (collision.hasCollision) {
      results.push({
        ...candidate,
        status: "needs-review",
        reason: `cross-type collision — ${collision.example}`,
        sampled: 0,
        confirmed: 0,
        bareSeriesCount: bareSeries.length,
        nationScopedSeriesCount: nationScopedSeries.length,
      });
      continue;
    }

    const sample = nationScopedSeries.slice(0, sampleSize);
    let confirmed = 0;
    let mismatched = 0;
    for (const row of sample) {
      const detected = detectIso3(row.id);
      if (!detected) continue;
      if (detected === candidate.iso3) confirmed++;
      else mismatched++;
    }

    if (mismatched > 0) {
      results.push({
        ...candidate,
        status: "needs-review",
        reason: `${mismatched}/${sample.length} sampled series ids disagree with ${candidate.iso3}`,
        sampled: sample.length,
        confirmed,
        bareSeriesCount: bareSeries.length,
        nationScopedSeriesCount: nationScopedSeries.length,
      });
      continue;
    }

    results.push({
      ...candidate,
      status: "auto-approved",
      reason:
        confirmed === 0
          ? "no id-code signal in sample — approved on containment check alone"
          : undefined,
      sampled: sample.length,
      confirmed,
      bareSeriesCount: bareSeries.length,
      nationScopedSeriesCount: nationScopedSeries.length,
    });
  }

  return results;
}
