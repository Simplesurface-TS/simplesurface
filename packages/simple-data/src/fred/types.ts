import { z } from "zod";

/**
 * FRED (Federal Reserve Economic Data) API wire types.
 *
 * Verified against the live API and the published docs on 2026-08-20. Two
 * shape facts drive most of the design here and are worth stating up front:
 *
 * 1. A FRED series carries NO geography column. `/fred/series` returns
 *    exactly `{id, title, units, frequency, seasonal_adjustment,
 *    last_updated, popularity, notes}` — nothing else. Geography, vintage
 *    basis and seasonal treatment are all baked into the opaque series id
 *    (`GDPC1`, `UNRATE`, `DCOILWTICO`) and surfaced only via tags. Unlike a
 *    World Bank indicator, a FRED series is therefore a COMPLETE key on its
 *    own — zero-dimensional, where a WB series is one-dimensional (country).
 *
 * 2. Numeric fields are not consistently typed across endpoints — the JSON
 *    responses are generated from the same backing model as the XML ones, so
 *    several arrive as strings. All numerics below use `z.coerce.number()`
 *    for that reason.
 */

// ────────────────────────────────────────────────────────────────
// Errors
// ────────────────────────────────────────────────────────────────

/**
 * FRED's error envelope. Confirmed live 2026-08-20: a request with no
 * `api_key` returns HTTP 400 with exactly
 * `{"error_code":400,"error_message":"Bad Request.  Variable api_key is not set. ..."}`.
 * This replaces the whole body — there is no partial payload alongside it.
 */
export const fredErrorSchema = z.object({
  error_code: z.coerce.number(),
  error_message: z.string(),
});
export type FredError = z.infer<typeof fredErrorSchema>;

// ────────────────────────────────────────────────────────────────
// Series
// ────────────────────────────────────────────────────────────────

/**
 * FRED's native frequencies. This is a strictly wider set than the `char(1)`
 * A/Q/M our current `observations` table allows — FRED serves daily, weekly,
 * biweekly and semiannual series, which is one of the schema changes this
 * provider forces.
 */
export const FRED_FREQUENCIES = ["D", "W", "BW", "M", "Q", "SA", "A"] as const;
export type FredFrequency = (typeof FRED_FREQUENCIES)[number];

/**
 * `frequency_short` also carries period-qualified weekly/biweekly variants
 * ("WEF" = Weekly Ending Friday, "BWEW" = Biweekly Ending Wednesday, ...).
 * Those are still weekly/biweekly data; the qualifier only says which day the
 * period closes on. Kept as a raw string and normalised separately rather
 * than enumerated here, so an unrecognised qualifier degrades to a usable
 * frequency instead of failing validation on an otherwise-fine series.
 */
export const fredSeriesRowSchema = z.object({
  id: z.string(),
  realtime_start: z.string(),
  realtime_end: z.string(),
  title: z.string(),
  observation_start: z.string(),
  observation_end: z.string(),
  frequency: z.string(),
  frequency_short: z.string(),
  units: z.string(),
  units_short: z.string(),
  seasonal_adjustment: z.string(),
  seasonal_adjustment_short: z.string(),
  last_updated: z.string(),
  /**
   * 0-100 relevance prior computed by FRED from actual usage. The World Bank
   * catalog has no equivalent, and our current ranking substitutes a
   * name-length penalty as a rough proxy for generality. This is the real
   * signal, and it is what the default-corpus cut is selected on.
   */
  popularity: z.coerce.number().default(0),
  /** Present on search results; absent from a bare `/fred/series` lookup. */
  group_popularity: z.coerce.number().optional(),
  /** Documented as optional — many series carry no notes at all. */
  notes: z.string().nullable().optional(),
});
export type FredSeriesRow = z.infer<typeof fredSeriesRowSchema>;

export const fredSeriesResponseSchema = z.object({
  realtime_start: z.string(),
  realtime_end: z.string(),
  seriess: z.array(fredSeriesRowSchema),
});

/**
 * `/fred/series/search`, `/fred/release/series` and `/fred/tags/series` all
 * return the same `seriess` array plus paging metadata, so one schema covers
 * every catalog-enumeration path.
 */
export const fredSeriesPageSchema = z.object({
  realtime_start: z.string(),
  realtime_end: z.string(),
  order_by: z.string().optional(),
  sort_order: z.string().optional(),
  count: z.coerce.number(),
  offset: z.coerce.number(),
  limit: z.coerce.number(),
  seriess: z.array(fredSeriesRowSchema),
});
export type FredSeriesPage = z.infer<typeof fredSeriesPageSchema>;

// ────────────────────────────────────────────────────────────────
// Observations
// ────────────────────────────────────────────────────────────────

/**
 * `value` is ALWAYS a string, and a missing observation is the single
 * character `"."` — not null, not an empty string, and not an omitted row.
 * Parsing it as a number without checking yields NaN, which is how a gap in
 * a series silently becomes a zero further downstream.
 */
export const fredObservationRowSchema = z.object({
  realtime_start: z.string(),
  realtime_end: z.string(),
  date: z.string(),
  value: z.string(),
});
export type FredObservationRow = z.infer<typeof fredObservationRowSchema>;

export const fredObservationsResponseSchema = z.object({
  realtime_start: z.string(),
  realtime_end: z.string(),
  observation_start: z.string(),
  observation_end: z.string(),
  units: z.string(),
  output_type: z.coerce.number(),
  file_type: z.string().optional(),
  order_by: z.string(),
  sort_order: z.string(),
  count: z.coerce.number(),
  offset: z.coerce.number(),
  limit: z.coerce.number(),
  observations: z.array(fredObservationRowSchema),
});

/** FRED's missing-value sentinel. */
export const FRED_MISSING_VALUE = ".";

// ────────────────────────────────────────────────────────────────
// Tags
// ────────────────────────────────────────────────────────────────

/**
 * Tags are FRED's only machine-readable classification. Three groups matter
 * to us:
 *   - `geo` / `geot`  — geography ("usa", "india", "nation", state/MSA tags)
 *   - `gen`           — general concepts, and crucially the licence signal
 *                       `copyrighted: citation required`
 *   - `freq` / `seas` — frequency and seasonal adjustment
 *
 * Verified live 2026-08-20: `copyrighted: citation required` covers ~210,000
 * of the ~845,500 series in the catalog. Since we cache and re-serve
 * observations rather than proxying them, that tag has to be an explicit
 * corpus filter and not an assumption.
 */
export const fredTagRowSchema = z.object({
  name: z.string(),
  group_id: z.string(),
  notes: z.string().nullable().optional(),
  created: z.string().optional(),
  popularity: z.coerce.number().default(0),
  series_count: z.coerce.number().default(0),
});
export type FredTagRow = z.infer<typeof fredTagRowSchema>;

export const fredTagsResponseSchema = z.object({
  order_by: z.string().optional(),
  sort_order: z.string().optional(),
  count: z.coerce.number(),
  offset: z.coerce.number(),
  limit: z.coerce.number(),
  tags: z.array(fredTagRowSchema),
});

/**
 * FRED's licence tags (`tag_group_id=cc`) — verified live 2026-08-23 against
 * `/tags?tag_group_id=cc`: exactly these three, and they partition the
 * catalog (their series counts sum to ~99.5% of the ~845,500-series total).
 * A series with none of them (rare) is `unrestricted` (`fredLicence()`,
 * normalize.ts).
 */
/** The licence tag that gates whether a series may enter the cached corpus. */
export const FRED_COPYRIGHT_TAG = "copyrighted: citation required";
/**
 * A distinct, more restrictive obligation than `FRED_COPYRIGHT_TAG` — FRED's
 * wording is "pre-approval required" from the publisher, not just citation.
 * Never checked anywhere before Gate 5 (CPO review, 2026-08-23): sample
 * check found it on `SP500`, `DJIA`, `NASDAQCOM`, `CSUSHPINSA`,
 * `BAMLH0A0HYM2` and the rest of the ICE BofA family — all live in the
 * default corpus, unfiltered, unlabelled.
 */
export const FRED_PREAPPROVAL_TAG = "copyrighted: pre-approval required";
/**
 * The largest of the three licence tags (618,060 series) — still an explicit
 * citation obligation, just not the copyright-restricted one
 * `FRED_COPYRIGHT_TAG` names. Collapsed into `unrestricted` by `fredLicence()`
 * before Gate 5, which understated the obligation on the majority of the
 * FRED-backed corpus.
 */
export const FRED_PUBLIC_DOMAIN_TAG = "public domain: citation requested";
/** Series FRED has stopped updating; excluded from the corpus. */
export const FRED_DISCONTINUED_TAG = "discontinued";
/** National-level geography, as opposed to state / county / MSA granularity. */
export const FRED_NATION_TAG = "nation";

// ────────────────────────────────────────────────────────────────
// Releases and sources (catalog enumeration)
// ────────────────────────────────────────────────────────────────

/**
 * FRED has no "list every series" endpoint, so the catalog can only be
 * enumerated by walking releases, categories or tags. Releases are the
 * cleanest axis: a few hundred of them, each mapping to a real publication
 * an analyst would recognise ("Employment Situation", "H.15 Selected
 * Interest Rates"), and each carrying a link we can cite.
 */
export const fredReleaseRowSchema = z.object({
  id: z.coerce.number(),
  realtime_start: z.string(),
  realtime_end: z.string(),
  name: z.string(),
  press_release: z.boolean().optional(),
  link: z.string().optional(),
  notes: z.string().nullable().optional(),
});
export type FredReleaseRow = z.infer<typeof fredReleaseRowSchema>;

export const fredReleasesResponseSchema = z.object({
  realtime_start: z.string().optional(),
  realtime_end: z.string().optional(),
  order_by: z.string().optional(),
  sort_order: z.string().optional(),
  count: z.coerce.number(),
  offset: z.coerce.number(),
  limit: z.coerce.number(),
  releases: z.array(fredReleaseRowSchema),
});

export const fredSourceRowSchema = z.object({
  id: z.coerce.number(),
  realtime_start: z.string(),
  realtime_end: z.string(),
  name: z.string(),
  link: z.string().optional(),
  notes: z.string().nullable().optional(),
});
export type FredSourceRow = z.infer<typeof fredSourceRowSchema>;

export const fredSourcesResponseSchema = z.object({
  realtime_start: z.string().optional(),
  realtime_end: z.string().optional(),
  order_by: z.string().optional(),
  sort_order: z.string().optional(),
  count: z.coerce.number(),
  offset: z.coerce.number(),
  limit: z.coerce.number(),
  sources: z.array(fredSourceRowSchema),
});

/**
 * `/fred/release/sources` — unlike every other catalog endpoint, this one
 * does NOT paginate: no `count`/`offset`/`limit` in the response at all,
 * confirmed live (Gate 2 review follow-up, 2026-08-21 — the first live sync
 * run crashed on release_id=3 with zod coercing the absent fields to NaN).
 * A release's source list is small (a handful of publishers) so FRED simply
 * returns all of it in one response.
 */
export const fredReleaseSourcesResponseSchema = z.object({
  realtime_start: z.string().optional(),
  realtime_end: z.string().optional(),
  sources: z.array(fredSourceRowSchema),
});
