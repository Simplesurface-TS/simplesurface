import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db.js";
import type { FredClient } from "../fred/client.js";
import { buildValidatedGeoMap, FRED_GEO_TAG_TO_ISO3, resolveGeography } from "../fred/geography.js";
import { fetchLiveGeoTags } from "../fred/geo-table-validation.js";
import {
  evaluateCorpusEligibility,
  fredLicence,
  normalizeFrequency,
  DEFAULT_CORPUS_RULES,
} from "../fred/normalize.js";
import type { CorpusRules } from "../fred/normalize.js";
import type { FredReleaseRow, FredSeriesRow, FredTagRow } from "../fred/types.js";
import { FRED_DISCONTINUED_TAG, FRED_NATION_TAG } from "../fred/types.js";
import { FRED_PROVIDER_ID } from "../provider.js";
import { indicators } from "../schema.js";
import { mapWithConcurrency } from "../util/concurrency.js";

const CHUNK_SIZE = 1000;

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * A release can have more than one upstream publisher (rare, but the schema
 * allows it — `/fred/release/sources` returns an array). Sorted by id and
 * joined so the result is deterministic across runs rather than depending on
 * FRED's own response ordering.
 */
function joinSourceNames(sources: readonly { id: number; name: string }[]): string | null {
  if (sources.length === 0) return null;
  return [...sources]
    .sort((a, b) => a.id - b.id)
    .map((s) => s.name)
    .join("; ");
}

export interface FredReleaseSyncCount {
  releaseId: number;
  releaseName: string;
  candidateCount: number;
  admittedCount: number;
  /** Previously-admitted rows taken out of default-corpus visibility this run. */
  archivedCount: number;
}

export interface FredCatalogSyncResult {
  releaseCount: number;
  candidateCount: number;
  admittedCount: number;
  archivedCount: number;
  perRelease: FredReleaseSyncCount[];
  /**
   * FRED_GEO_TAG_TO_ISO3 entries that did NOT appear in the live
   * `/fred/tags?tag_group_id=geo` vocabulary this run — a stale or wrong
   * table entry (geography.ts point 2). Empty on a healthy run.
   */
  droppedGeoTableEntries: string[];
  /**
   * Geography-group tags seen on admitted series that have NO table entry
   * at all, with how many admitted series carried each — the "why is this
   * series not country-scoped" answer the review required, without
   * re-running the sync.
   */
  unmappedGeoTags: Array<{ tag: string; count: number }>;
}

/**
 * Explicit discriminated union (not left to inference) for the per-candidate
 * walk result — inference across the two return points of an async arrow
 * widened `row`/`ineligibleCode` to include `undefined` on the other branch
 * rather than narrowing cleanly on `"row" in r` / `"ineligibleCode" in r`.
 */
type FredCandidateResult =
  | { row: ReturnType<typeof buildFredIndicatorRow> }
  | { ineligibleCode: string };

function buildFredIndicatorRow(
  series: FredSeriesRow,
  release: FredReleaseRow,
  upstreamSourceName: string | null,
  iso3: string | null,
  licence: string,
  syncedAt: Date
) {
  const frequency = normalizeFrequency(series.frequency_short);
  if (!frequency) {
    throw new Error(
      `unreachable: ${series.id} passed evaluateCorpusEligibility with an unrecognised frequency`
    );
  }
  return {
    providerId: FRED_PROVIDER_ID,
    datasetId: String(release.id),
    code: series.id,
    name: series.title,
    unit: series.units,
    // FRED has no dotted-code family convention (WB's NY.GDP.MKTP.CD/CN/KD
    // pattern) to cluster on — each series is its own singleton family for
    // now. Cross-provider family clustering (e.g. grouping a FRED series
    // with its World Bank duplicate) is Gate 3 (unified search) scope, done
    // against real overlap cases rather than invented here.
    variantLabel: "",
    datasetName: release.name,
    upstreamSourceName,
    // Bound INTO the concept (Gate 1 required change 2) because FRED's
    // geography lives in the series' tags, not a query parameter — unlike a
    // World Bank row, there is nothing left to resolve at read time.
    dimensions: iso3 ? { iso3 } : {},
    // Gate 5 (provenance): fetched from the same /series/tags call geography
    // already reads (no extra request) — see fredLicence(), fred/normalize.ts.
    licence,
    topics: [],
    // The walk only ever reaches here for a series that already passed
    // evaluateCorpusEligibility, so every admitted row IS the default
    // corpus — there is no separate "cataloged but not admitted" tier the
    // way WB has non-default source databases.
    inDefaultCorpus: true,
    isArchived: false,
    familyStem: series.id,
    nativeFrequency: frequency,
    syncedAt,
  };
}

async function upsertFredIndicators(db: Db, rows: ReturnType<typeof buildFredIndicatorRow>[]) {
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    await db
      .insert(indicators)
      .values(batch)
      .onConflictDoUpdate({
        target: [indicators.providerId, indicators.datasetId, indicators.code],
        set: {
          name: sql`excluded.name`,
          unit: sql`excluded.unit`,
          datasetName: sql`excluded.dataset_name`,
          upstreamSourceName: sql`excluded.upstream_source_name`,
          dimensions: sql`excluded.dimensions`,
          licence: sql`excluded.licence`,
          nativeFrequency: sql`excluded.native_frequency`,
          syncedAt: sql`excluded.synced_at`,
          // A row re-admitted after a prior archival (e.g. a rule tightened
          // then loosened again) should come back visible — upsert is the
          // only path that revisits a previously-archived code, so this is
          // also the un-archive path, not just a metadata refresh.
          isArchived: sql`excluded.is_archived`,
        },
      });
  }
}

/**
 * Archives (never deletes — full audit trail, per Joshua's 2026-08-24
 * ruling) previously-admitted rows whose series failed eligibility on this
 * run. Scoped to `codes` actually seen as candidates in `releaseId` this
 * walk: a series eligibility now excludes (any reason — pre-approval, a
 * popularity drop, newly discontinued) but that already has an admitted row
 * needs that row taken out of default-corpus visibility, or the exclusion
 * only ever applies to future admissions and the existing row sits there
 * unaffected forever.
 */
async function archivePreviouslyAdmitted(
  db: Db,
  releaseId: number,
  codes: string[]
): Promise<number> {
  let archived = 0;
  for (const batch of chunk(codes, CHUNK_SIZE)) {
    const result = await db
      .update(indicators)
      .set({ isArchived: true })
      .where(
        and(
          eq(indicators.providerId, FRED_PROVIDER_ID),
          eq(indicators.datasetId, String(releaseId)),
          inArray(indicators.code, batch),
          eq(indicators.isArchived, false)
        )
      );
    archived += result.rowCount ?? 0;
  }
  return archived;
}

export interface SyncFredCatalogOptions {
  rules?: CorpusRules;
  /**
   * Release ids to skip entirely — the resume mechanism (review, 2026-08-21:
   * "before any long run: make it resumable"). The CLI persists completed
   * release ids to a checkpoint file and passes them back in here on restart,
   * so a crash or a deliberate stop mid-walk only re-does the in-flight
   * release, not the whole multi-hour job.
   */
  skipReleaseIds?: ReadonlySet<number>;
  /**
   * Fires once per release actually processed (not for a skipped one), after
   * its rows are committed — the checkpoint-write and progress-log hook. Not
   * awaited-blocking on anything slow by design: the CLI uses it to append
   * one line to a checkpoint file, which is fast.
   */
  onReleaseComplete?: (result: FredReleaseSyncCount) => void;
  /**
   * How many `/series/tags` requests run concurrently within one release.
   * The RateLimiter (not this) is what actually protects FRED's 120/min
   * ceiling — concurrency here only controls how many requests are ever
   * *queued* waiting for a rate-limiter slot. Measured live (review
   * follow-up, 2026-08-21): sequential (effectively 1) fetching left the
   * walk running at ~14 requests/min against a 110/min budget, an ~8x
   * shortfall — round-trip latency, not the rate limit, was the ceiling.
   */
  concurrency?: number;
}

/**
 * Walks every FRED release, admits series passing `evaluateCorpusEligibility`
 * into the catalog, and reports geography-mapping health alongside the usual
 * counts. Idempotent: safe to re-run (upsert on provider_id/dataset_id/code).
 *
 * Cost shape, per release (331 total): one `/release/series` call (cheap,
 * paginated), filtered server-side with `tag_names: nation` (the corpus is
 * national-level series only — the popularity measurement this sync targets
 * was taken against that same scope) and `exclude_tag_names: discontinued`,
 * plus a local popularity filter — all free, since FredSeriesRow already
 * carries `popularity`. Only SURVIVING candidates get a `/series/tags` call,
 * fetched with bounded concurrency (see `SyncFredCatalogOptions.concurrency`)
 * because geography and licence are tag-only facts. At the measured
 * ~6,400-series corpus this is ~6,400 additional calls — the long walk the
 * review warned not to fan out UNBOUNDED, not a mandate to run it strictly
 * sequentially. One `/release/sources` call per release (331 total, not per
 * series) supplies `upstream_source_name`.
 */
export async function syncFredCatalog(
  db: Db,
  fred: FredClient,
  options: SyncFredCatalogOptions = {}
): Promise<FredCatalogSyncResult> {
  const rules = options.rules ?? DEFAULT_CORPUS_RULES;
  const skipReleaseIds = options.skipReleaseIds ?? new Set<number>();
  const concurrency = options.concurrency ?? 10;

  // Targeted per-tag lookups (fetchLiveGeoTags), not a full-vocabulary walk
  // — the walk is reproducibly lossy over FRED's own pagination (Gate 3
  // review, 2026-08-21; see fetchLiveGeoTags's doc comment).
  const [allReleases, liveGeoTags] = await Promise.all([
    fred.fetchReleases(),
    fetchLiveGeoTags(fred, Object.keys(FRED_GEO_TAG_TO_ISO3)),
  ]);
  const releases = allReleases.filter((r) => !skipReleaseIds.has(r.id));
  const { map: geoMap, droppedEntries } = buildValidatedGeoMap(liveGeoTags);

  const unmappedGeoTagCounts = new Map<string, number>();
  const perRelease: FredReleaseSyncCount[] = [];
  let candidateCount = 0;
  let admittedCount = 0;
  let archivedCount = 0;

  for (const release of releases) {
    // tag_names: nation restores the measured ~6,400-series corpus scope
    // (review, 2026-08-21) — without it every US state/metro/county series
    // is eligible too (e.g. the "ga" geot=state tag alone carries 20,972
    // series). It also collapses the per-series /series/tags fan-out below
    // to national series only, a large saving against the 120/min budget.
    const seriesRows = await fred.fetchReleaseSeries(release.id, {
      tagNames: [FRED_NATION_TAG],
      excludeTagNames: [FRED_DISCONTINUED_TAG],
    });
    // Deliberately duplicates two of evaluateCorpusEligibility's five criteria
    // (popularity, frequency) here rather than calling it once per row — the
    // other three (copyright, discontinued, pre-approval) need a /series/tags
    // call this pre-filter exists specifically to avoid fanning out for every
    // series in a release. Consequence: candidateCount and admittedCount can
    // now genuinely diverge (they didn't under the pre-2026-08-24 defaults,
    // where excludeCopyrighted/excludePreApprovalRequired-equivalent were both
    // off) — a candidate can still fail eligibility below on the
    // pre-approval-required check. That is expected, not a bug: this
    // pre-filter was never meant to be exhaustive, only to avoid fanning out
    // on the criteria that don't need a tag fetch.
    const candidates = seriesRows.filter(
      (row) =>
        row.popularity >= rules.minPopularity && normalizeFrequency(row.frequency_short) !== null
    );
    candidateCount += candidates.length;

    if (candidates.length === 0) {
      const result: FredReleaseSyncCount = {
        releaseId: release.id,
        releaseName: release.name,
        candidateCount: 0,
        admittedCount: 0,
        archivedCount: 0,
      };
      perRelease.push(result);
      options.onReleaseComplete?.(result);
      continue;
    }

    const upstreamSources = await fred.fetchReleaseSources(release.id);
    const upstreamSourceName = joinSourceNames(upstreamSources);
    const syncedAt = new Date();

    // Concurrent (bounded), not sequential — see SyncFredCatalogOptions.concurrency.
    const built = await mapWithConcurrency<FredSeriesRow, FredCandidateResult>(
      candidates,
      concurrency,
      async (series) => {
        const tags: FredTagRow[] = await fred.fetchSeriesTags(series.id);
        const eligibility = evaluateCorpusEligibility(series, tags, rules);
        if (!eligibility.eligible) return { ineligibleCode: series.id };

        for (const tag of tags) {
          if (tag.group_id !== "geo") continue;
          const key = tag.name.toLowerCase();
          if (!geoMap.has(key)) {
            unmappedGeoTagCounts.set(key, (unmappedGeoTagCounts.get(key) ?? 0) + 1);
          }
        }
        const iso3 = resolveGeography(tags, geoMap);
        const licence = fredLicence(tags);
        return {
          row: buildFredIndicatorRow(series, release, upstreamSourceName, iso3, licence, syncedAt),
        };
      }
    );
    const rows = built.flatMap((r) => ("row" in r ? [r.row] : []));
    const ineligibleCodes = built.flatMap((r) => ("ineligibleCode" in r ? [r.ineligibleCode] : []));

    await upsertFredIndicators(db, rows);
    // Previously-admitted rows among this release's candidates that no
    // longer pass — takes them out of default-corpus visibility. Series that
    // simply dropped out of `candidates` entirely (e.g. no longer national,
    // or newly server-side-excluded as discontinued) are not covered by this
    // sweep; that is a pre-existing gap, not one this ruling introduced.
    const releaseArchivedCount =
      ineligibleCodes.length > 0
        ? await archivePreviouslyAdmitted(db, release.id, ineligibleCodes)
        : 0;
    admittedCount += rows.length;
    archivedCount += releaseArchivedCount;
    const result: FredReleaseSyncCount = {
      releaseId: release.id,
      releaseName: release.name,
      candidateCount: candidates.length,
      admittedCount: rows.length,
      archivedCount: releaseArchivedCount,
    };
    perRelease.push(result);
    options.onReleaseComplete?.(result);
  }

  return {
    releaseCount: allReleases.length,
    candidateCount,
    admittedCount,
    archivedCount,
    perRelease,
    droppedGeoTableEntries: droppedEntries,
    unmappedGeoTags: [...unmappedGeoTagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count),
  };
}
