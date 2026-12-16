import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db.js";
import { FRED_PROVIDER_ID, WORLD_BANK_PROVIDER_ID } from "../provider.js";
import { countries as countriesTable } from "../schema.js";
import { type Family, groupByFamily } from "./families.js";

export interface SearchOptions {
  countries?: string[];
  includeAggregates?: boolean;
  includeNonDefaultCorpus?: boolean;
  limit?: number;
}

export interface AvailabilityInfo {
  requested: string[];
  available: string[];
  missing: string[];
  /**
   * Requested countries `indicator_coverage` has actually been warmed for —
   * regardless of whether it found data. Without this, "never warmed" and
   * "warmed and confirmed absent" were indistinguishable to callers, and the
   * pane rendered both as "no data" (coverage brief §2). A country in
   * `missing` but not in `covered` is unknown, not confirmed absent.
   */
  covered: string[];
  label?: string;
}

export interface SearchIndicatorResult {
  code: string;
  name: string;
  unit: string;
  variantLabel: string;
  familyStem: string;
  providerId: string;
  datasetId: string;
  datasetName: string;
  /** The upstream publisher behind a re-published series (BLS, OECD, ...). NULL for a WB row. */
  upstreamSourceName: string | null;
  /** `indicators.dimensions.iso3` — a country bound INTO the concept (a FRED row). Null for a WB row: country is a query parameter, not part of the concept. */
  boundIso3: string | null;
  inDefaultCorpus: boolean;
  nativeFrequency: "A" | "Q" | "M";
  score: number;
  availability?: AvailabilityInfo;
}

interface CandidateRow {
  code: string;
  name: string;
  unit: string;
  variant_label: string;
  family_stem: string;
  provider_id: string;
  dataset_id: string;
  dataset_name: string;
  upstream_source_name: string | null;
  in_default_corpus: boolean;
  native_frequency: "A" | "Q" | "M";
  fts_rank: number;
  trgm_sim: number;
  available_countries: string[] | null;
  covered_countries: string[] | null;
  /**
   * `indicators.dimensions->>'iso3'` — a country bound INTO the concept
   * itself (a FRED row like DEXINUS), as opposed to `available_countries`/
   * `covered_countries`, which describe a WB-style row's query-time
   * country availability (Gate 3 review, 2026-08-21: "the rule from Gate
   * 0 — a row matches if its bound iso3 equals the requested country, or
   * it binds no country and coverage says data exists").
   */
  bound_iso3: string | null;
  [key: string]: unknown;
}

/** Number of CONCEPTS (families) to return, not variants — a family's variants are never truncated. */
const DEFAULT_LIMIT = 200;

/** Word-boundary check; used to rank "GDP" as a whole word above a mid-word substring hit. */
function matchTier(name: string, query: string): number {
  const lowerName = name.toLowerCase();
  const lowerQuery = query.toLowerCase().trim();
  if (!lowerQuery) return 0;
  if (lowerName.startsWith(lowerQuery)) return 3;
  const boundaryPattern = new RegExp(`\\b${escapeRegExp(lowerQuery)}\\b`, "i");
  if (boundaryPattern.test(name)) return 2;
  if (lowerName.includes(lowerQuery)) return 1;
  return 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Ranks and groups indicators by family. Applies, in order: hard filter
 * (archived always excluded, non-default corpus excluded unless opted in),
 * exact-code short-circuit, text score (FTS + trigram), country-availability
 * boost/demotion, and a generality (name-length) penalty. See brief §4.3.
 */
export async function search(
  db: Db,
  query: string,
  opts: SearchOptions = {}
): Promise<Family<SearchIndicatorResult>[]> {
  const trimmedQuery = query.trim();
  const includeNonDefaultCorpus = opts.includeNonDefaultCorpus ?? false;
  const limit = opts.limit ?? DEFAULT_LIMIT;

  const requestedCountries = await resolveRequestedCountries(
    db,
    opts.countries,
    opts.includeAggregates ?? false
  );

  const candidateRows = await fetchCandidates(
    db,
    trimmedQuery,
    includeNonDefaultCorpus,
    requestedCountries
  );

  const results: SearchIndicatorResult[] = candidateRows.map((row) => {
    const tier = matchTier(row.name, trimmedQuery);
    const isExactCode = row.code.toUpperCase() === trimmedQuery.toUpperCase();

    let availability: AvailabilityInfo | undefined;
    let availabilityScore = 0;
    if (requestedCountries.length > 0) {
      if (row.bound_iso3 !== null) {
        // A row with geography bound INTO the concept (Gate 3 review,
        // 2026-08-21, the Gate 0 rule): it matches a requested country by
        // being ABOUT that country, not by an indicator_coverage warm pass
        // — there is nothing left to warm, the binding is definitive the
        // moment it was synced. A bound row for a country nobody asked for
        // is demoted exactly like a WB row confirmed to have no data for
        // every requested country: present if the query still surfaces it
        // on text relevance alone, but never outranking an actual match.
        const matchesRequested = requestedCountries.includes(row.bound_iso3);
        availability = {
          requested: requestedCountries,
          available: matchesRequested ? [row.bound_iso3] : [],
          missing: matchesRequested ? [] : requestedCountries,
          covered: requestedCountries,
          label: matchesRequested ? undefined : `no data for ${requestedCountries.join(", ")}`,
        };
        availabilityScore = matchesRequested ? 500 : -1_000_000;
      } else {
        const available = row.available_countries ?? [];
        const covered = row.covered_countries ?? [];
        const missing = requestedCountries.filter((c) => !available.includes(c));
        const hasAnyData = available.length > 0;
        // A country only counts as "confirmed no data" if indicator_coverage has
        // actually been warmed for it — an indicator the warm pass hasn't reached
        // yet must not be demoted as if it were known to have no data.
        const confirmedMissing = missing.filter((c) => covered.includes(c));
        const allRequestedConfirmedMissing =
          !hasAnyData && confirmedMissing.length === requestedCountries.length;

        availability = {
          requested: requestedCountries,
          available,
          missing,
          covered,
          label: allRequestedConfirmedMissing
            ? `no data for ${confirmedMissing.join(", ")}`
            : undefined,
        };
        if (hasAnyData) availabilityScore = 500;
        else if (allRequestedConfirmedMissing) availabilityScore = -1_000_000;
      }
    }

    const score =
      (isExactCode ? 1_000_000_000 : 0) +
      tier * 1000 +
      row.fts_rank * 100 +
      row.trgm_sim * 50 +
      availabilityScore -
      row.name.length * 0.5;

    return {
      code: row.code,
      name: row.name,
      unit: row.unit,
      variantLabel: row.variant_label,
      familyStem: row.family_stem,
      providerId: row.provider_id,
      datasetId: row.dataset_id,
      datasetName: row.dataset_name,
      upstreamSourceName: row.upstream_source_name,
      boundIso3: row.bound_iso3,
      inDefaultCorpus: row.in_default_corpus,
      nativeFrequency: row.native_frequency,
      score,
      availability,
    };
  });

  const deduped = dedupeFredWorldBankMirrors(preferCanonicalSource(results));
  deduped.sort((a, b) => b.score - a.score);

  // Group BEFORE limiting: the limit counts concepts, not variants (brief §1b/§2.3).
  // Slicing the flat variant list first — as this used to do — could cut a
  // family's tail variants or drop a whole lower-ranked family even though it
  // still had room under the limit, once the group-by collapsed duplicates.
  return groupByFamily(deduped).slice(0, limit);
}

/** World Development Indicators — the World Bank's flagship database. */
const CANONICAL_SOURCE_ID = "2";

/**
 * The same WB code is sometimes catalogued under two sources — e.g.
 * `BN.CAB.XOKA.CD` under both WDI (2) and IDS (6), same code, same data
 * (closeout brief item 5). Left alone, each copy forms its own
 * single-variant family (grouping keys on `datasetId:familyStem`), so the
 * analyst sees two visually identical "Current account balance" rows. Keep
 * the WDI copy when both appear in THIS result set; otherwise keep
 * whichever scored highest. Catalog rows for the non-preferred source are
 * never touched here — only this in-memory list collapses — because the
 * non-preferred copy may be the only one actually serving a given country.
 *
 * Still hardcoded to the WDI id, and still WB-only — dedup ACROSS providers
 * (a FRED row mirroring a WB one) is a different shape, handled separately
 * by `dedupeFredWorldBankMirrors` below, because it isn't a same-code
 * collision: FRED's code for a WB-mirrored series is derived, not identical
 * (Gate 3 review, 2026-08-21).
 */
export function preferCanonicalSource<T extends { code: string; datasetId: string; score: number }>(
  results: T[]
): T[] {
  const bestByCode = new Map<string, T>();
  for (const row of results) {
    const existing = bestByCode.get(row.code);
    if (!existing) {
      bestByCode.set(row.code, row);
      continue;
    }
    const existingIsCanonical = existing.datasetId === CANONICAL_SOURCE_ID;
    const rowIsCanonical = row.datasetId === CANONICAL_SOURCE_ID;
    if (rowIsCanonical && !existingIsCanonical) {
      bestByCode.set(row.code, row);
    } else if (rowIsCanonical === existingIsCanonical && row.score > existing.score) {
      bestByCode.set(row.code, row);
    }
  }
  return results.filter((row) => bestByCode.get(row.code) === row);
}

/**
 * FRED mirrors a subset of World Bank indicators verbatim, per country — the
 * concrete case the Gate 3 review named: `FPCPITOTLZGIND` (release 234,
 * `upstreamSourceName` "World Bank") is `FP.CPI.TOTL.ZG`'s dots stripped
 * plus the bound country's ISO3 appended, and it's the same number from the
 * same publisher as WB's own row for IND. When BOTH are already present in
 * THIS result set — this matches against already-fetched rows, deliberately
 * NOT a second query or a row-to-row `GROUP BY`, since one WB row
 * corresponds to many per-country FRED mirrors, an asymmetry a GROUP BY
 * can't express — the WB row wins: same publisher, and it already covers
 * every country via its own query-time iso3 parameter, so the FRED mirror
 * would just be the same concept shown a second time.
 *
 * A FRED row with no bound country, or one whose derived code doesn't match
 * any WB row actually present, is untouched — this only removes a proven
 * duplicate, never a FRED row that happens to share a publisher name.
 */
function dedupeFredWorldBankMirrors<
  T extends {
    code: string;
    providerId: string;
    upstreamSourceName: string | null;
    boundIso3: string | null;
  },
>(results: T[]): T[] {
  const wbDedottedCodes = new Set<string>();
  for (const row of results) {
    if (row.providerId === WORLD_BANK_PROVIDER_ID) {
      wbDedottedCodes.add(row.code.toUpperCase().replace(/\./g, ""));
    }
  }
  if (wbDedottedCodes.size === 0) return results;

  return results.filter((row) => {
    if (row.providerId !== FRED_PROVIDER_ID) return true;
    if (!row.upstreamSourceName?.includes("World Bank")) return true;
    if (!row.boundIso3) return true;
    const upperCode = row.code.toUpperCase();
    if (!upperCode.endsWith(row.boundIso3)) return true;
    const withoutCountrySuffix = upperCode.slice(0, upperCode.length - row.boundIso3.length);
    return !wbDedottedCodes.has(withoutCountrySuffix);
  });
}

async function resolveRequestedCountries(
  db: Db,
  countries: string[] | undefined,
  includeAggregates: boolean
): Promise<string[]> {
  if (!countries || countries.length === 0) return [];
  if (includeAggregates) return countries;

  const rows = await db
    .select({ iso3: countriesTable.iso3 })
    .from(countriesTable)
    .where(and(inArray(countriesTable.iso3, countries), eq(countriesTable.isAggregate, false)));
  return rows.map((r) => r.iso3);
}

async function fetchCandidates(
  db: Db,
  query: string,
  includeNonDefaultCorpus: boolean,
  requestedCountries: string[]
): Promise<CandidateRow[]> {
  if (!query) {
    return [];
  }

  const corpusFilter = includeNonDefaultCorpus ? sql`true` : sql`i.in_default_corpus = true`;

  // Correlated on (provider_id, dataset_id, indicator_code) — dataset_id
  // alone is no longer guaranteed globally unique now that a second provider
  // can exist (brief required change 2's fix trace: without the provider_id
  // correlation a coincidental dataset_id collision across providers could
  // pull in another provider's coverage rows).
  const availabilityJoin =
    requestedCountries.length > 0
      ? sql`(
          SELECT array_agg(DISTINCT ic.iso3)
          FROM indicator_coverage ic
          WHERE ic.indicator_code = i.code
            AND ic.provider_id = i.provider_id
            AND ic.dataset_id = i.dataset_id
            AND ic.iso3 IN (${requestedCountries})
            AND ic.has_data = true
        )`
      : sql`NULL::text[]`;

  const coveredJoin =
    requestedCountries.length > 0
      ? sql`(
          SELECT array_agg(DISTINCT ic.iso3)
          FROM indicator_coverage ic
          WHERE ic.indicator_code = i.code
            AND ic.provider_id = i.provider_id
            AND ic.dataset_id = i.dataset_id
            AND ic.iso3 IN (${requestedCountries})
        )`
      : sql`NULL::text[]`;

  // Gate 4 review, 2026-08-22: the LIMIT 2000 cut used to be blind to country
  // relevance — availability is computed below (available_countries,
  // covered_countries) but was absent from ORDER BY, so a row with data for
  // the requested country could be cut in favour of one confirmed to have
  // none, with the country filter only applying AFTER rows were already
  // discarded. This tier approximates the JS scorer's three buckets (bound
  // match or has-data > unknown/uncovered > bound mismatch or
  // confirmed-missing) ahead of text relevance in the cut itself — not the
  // full JS score (`tier` stays out; it doesn't change WHICH rows are worth
  // keeping under the cap the way availability does). A no-op (constant)
  // when there's no country filter, matching the JS scorer applying none
  // either.
  //
  // Computed in a CTE, not inline in the outer ORDER BY: a first attempt
  // referenced `available_countries`/`covered_countries` from inside a CASE
  // in ORDER BY and failed live ("column available_countries does not
  // exist") — Postgres only resolves a SELECT-list alias in ORDER BY for a
  // BARE reference, not one nested inside a larger expression. Wrapping the
  // candidate select as a derived table makes those genuine output columns
  // the outer query can address freely.
  const availabilityTierExpr =
    requestedCountries.length > 0
      ? sql`(
          CASE
            WHEN bound_iso3 IS NOT NULL THEN
              CASE WHEN bound_iso3 IN (${requestedCountries}) THEN 2 ELSE 0 END
            WHEN available_countries IS NOT NULL AND array_length(available_countries, 1) > 0 THEN 2
            -- covered_countries contains requestedCountries, spelled without
            -- a bound array parameter: drizzle's sql interpolation expands
            -- an array into an IN (...) list (as used above and elsewhere in
            -- this file), not a single text[]-typed bind -- passing one
            -- through a ::text[] cast here failed live ("malformed array
            -- literal") because pg received the JS array as one unparseable
            -- scalar, not an array literal.
            WHEN covered_countries IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM unnest(ARRAY[${sql.join(
                  requestedCountries.map((c) => sql`${c}`),
                  sql`, `
                )}]::text[]) rc
                WHERE rc <> ALL(covered_countries)
              ) THEN 0
            ELSE 1
          END
        )`
      : sql`1`;

  const result = await db.execute<CandidateRow>(sql`
    WITH candidates AS (
      SELECT
        i.code,
        i.name,
        i.unit,
        i.variant_label,
        i.family_stem,
        i.provider_id,
        i.dataset_id,
        i.dataset_name,
        i.upstream_source_name,
        i.in_default_corpus,
        i.native_frequency,
        ts_rank(to_tsvector('english', i.name), plainto_tsquery('english', ${query})) AS fts_rank,
        similarity(i.name, ${query}) AS trgm_sim,
        ${availabilityJoin} AS available_countries,
        ${coveredJoin} AS covered_countries,
        i.dimensions->>'iso3' AS bound_iso3,
        (upper(i.code) = upper(${query})) AS is_exact_code
      FROM indicators i
      WHERE i.is_archived = false
        AND ${corpusFilter}
        AND (
          upper(i.code) = upper(${query})
          OR to_tsvector('english', i.name) @@ plainto_tsquery('english', ${query})
          OR similarity(i.name, ${query}) > 0.15
          OR i.name ILIKE ${"%" + query + "%"}
        )
    )
    -- Total order, not just a relevance proxy: LIMIT without ORDER BY lets
    -- Postgres return an arbitrary 2000-row subset of a larger match set,
    -- not just arbitrarily-ordered ties within it (Gate 3 review,
    -- 2026-08-22 — traced from an observed tie-order flip on a re-run).
    -- Exact-code match, country availability, and text relevance decide who's
    -- worth keeping under the cut, in that order (Gate 4 review, 2026-08-22 —
    -- availability added ahead of text relevance so the cut can no longer
    -- discard a country-relevant row in favour of a confirmed-irrelevant one);
    -- (provider_id, dataset_id, code) is the indicators PK, so it's
    -- guaranteed unique and makes the whole ORDER BY deterministic.
    SELECT * FROM candidates
    ORDER BY
      is_exact_code DESC,
      ${availabilityTierExpr} DESC,
      fts_rank DESC,
      trgm_sim DESC,
      provider_id,
      dataset_id,
      code
    LIMIT 2000
  `);

  return result.rows;
}
