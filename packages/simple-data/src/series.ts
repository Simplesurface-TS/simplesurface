import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { type Attribution, buildAttribution } from "./attribution.js";
import type { Db } from "./db.js";
import type { FredFrequency } from "./fred/types.js";
import { WORLD_BANK_PROVIDER_ID } from "./provider.js";
import { indicators, observations, seriesCache } from "./schema.js";
import { WbApiError, type WbClient, type WbFrequency } from "./wb/client.js";
import { resolveObservationIso3, type WbObservationRow } from "./wb/types.js";

/**
 * The shared, provider-agnostic frequency type carried on `SeriesResult`/
 * `SeriesObservation` — a superset of `WbFrequency` (A/Q/M) that also admits
 * FRED's wider D/W/BW/SA codes, matching `observations`/`series_cache`'s
 * `varchar(2)` column (widened for exactly this in migration 0007). This
 * file's own functions are WB-only and stay typed on the narrower
 * `WbFrequency` internally — only the shared result types need the wide
 * union (Gate 4).
 */
export type Frequency = FredFrequency;
export type Period = string;

export class SeriesUnavailableError extends Error {
  constructor(
    public readonly indicatorCode: string,
    public readonly iso3s: string[],
    cause?: unknown,
    providerName = "World Bank"
  ) {
    super(
      `No cached data for ${indicatorCode} (${iso3s.join(", ") || "no dimension"}) and ${providerName} is unreachable`
    );
    this.name = "SeriesUnavailableError";
    this.cause = cause;
  }
}

/**
 * `iso3` is nullable to admit a zero-dimension FRED series (one with no
 * bound country at all — DCOILWTICO, not DEXINUS). A WB observation always
 * carries a real iso3, per `buildObsRows`/`queryObservations`'s own filters
 * below (this file is WB-only; only `fred/series.ts` produces a null one).
 */
export interface SeriesObservation {
  iso3: string | null;
  period: Period;
  frequency: Frequency;
  value: number | null;
}

export interface SeriesResult {
  datasetId: string;
  indicatorCode: string;
  frequency: Frequency;
  periodFormat: string;
  observations: SeriesObservation[];
  attribution: Attribution;
  stale: boolean;
  staleAgeMs?: number;
}

/**
 * How long a cached row is served without a live WB round-trip (closeout
 * brief item 1). WB's `lastupdated` moves at most weekly for annual series
 * — 7 days gives a full slow cycle of margin before we'd risk serving a
 * truly stale figure, while eliminating the ~82s freshness probe from the
 * read path for the vast majority of requests. Staleness beyond that is
 * still bounded by "how long since anyone asked", not by this window alone
 * — every cache hit, fresh or not, still kicks off a background
 * revalidation (see `revalidateInBackground`).
 */
export const FRESHNESS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * De-dupes concurrent background revalidations for the same series so a
 * burst of requests for one indicator doesn't fire N overlapping WB calls.
 */
const inFlightRevalidations = new Set<string>();

function revalidationKey(
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  frequency: Frequency
): string {
  return [datasetId, indicatorCode, [...iso3s].sort().join(","), frequency].join("|");
}

interface CacheRow {
  iso3: string;
  wbLastUpdated: string | null;
  fetchedAt: Date;
  periodStart: string;
  periodEnd: string;
}

export function frequencyLabel(frequency: Frequency): "annual" | "quarterly" | "monthly" {
  return frequency === "M" ? "monthly" : frequency === "Q" ? "quarterly" : "annual";
}

export function periodFormat(frequency: Frequency): string {
  return frequency === "M" ? "YYYYMnn" : frequency === "Q" ? "YYYYQn" : "YYYY";
}

export function defaultPeriodRange(frequency: Frequency): { from: string; to: string } {
  const year = new Date().getFullYear();
  if (frequency === "M") return { from: `${year - 1}M01`, to: `${year}M12` };
  if (frequency === "Q") return { from: `${year - 2}Q1`, to: `${year}Q4` };
  return { from: String(year - 10), to: String(year) };
}

function seriesPerPage(iso3s: string[], frequency: Frequency): number {
  return Math.max(200, iso3s.length * (frequency === "M" ? 132 : frequency === "Q" ? 48 : 12));
}

interface ObsRow {
  providerId: string;
  indicatorCode: string;
  datasetId: string;
  iso3: string;
  /** Always `{iso3}` for a WB row — this is what dimensionHash (a PK column) is generated from, so leaving it at the schema's bare `{}` default would collide every country onto the same row. */
  dimensions: { iso3: string };
  period: string;
  frequency: WbFrequency;
  value: number | null;
}

function buildObsRows(
  rows: WbObservationRow[],
  datasetId: string,
  indicatorCode: string,
  frequency: WbFrequency
): ObsRow[] {
  return rows
    .map((row) => ({ row, iso3: resolveObservationIso3(row) }))
    .filter((r): r is { row: WbObservationRow; iso3: string } => r.iso3 !== null)
    .map(({ row, iso3 }) => ({
      providerId: WORLD_BANK_PROVIDER_ID,
      indicatorCode,
      datasetId,
      iso3,
      dimensions: { iso3 },
      period: row.date,
      frequency,
      value: row.value,
    }));
}

/** Shared write path for both a live cache-miss fetch and a background revalidation. */
async function persistFetch(
  db: Db,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  from: string,
  to: string,
  frequency: WbFrequency,
  obsRows: ObsRow[],
  lastUpdated: string | null,
  fetchedAt: Date
): Promise<void> {
  if (obsRows.length > 0) {
    await db
      .insert(observations)
      .values(obsRows)
      .onConflictDoUpdate({
        target: [
          observations.providerId,
          observations.datasetId,
          observations.indicatorCode,
          observations.dimensionHash,
          observations.period,
          observations.frequency,
        ],
        set: { value: sql`excluded.value` },
      });
  }
  await db
    .insert(seriesCache)
    .values(
      iso3s.map((iso3) => ({
        providerId: WORLD_BANK_PROVIDER_ID,
        indicatorCode,
        datasetId,
        iso3,
        dimensions: { iso3 },
        frequency,
        wbLastUpdated: lastUpdated,
        fetchedAt,
        periodStart: from,
        periodEnd: to,
      }))
    )
    .onConflictDoUpdate({
      target: [
        seriesCache.providerId,
        seriesCache.datasetId,
        seriesCache.indicatorCode,
        seriesCache.dimensionHash,
        seriesCache.frequency,
      ],
      set: {
        wbLastUpdated: sql`excluded.wb_last_updated`,
        fetchedAt: sql`excluded.fetched_at`,
        periodStart: sql`excluded.period_start`,
        periodEnd: sql`excluded.period_end`,
      },
    });
}

/**
 * Cheap (~1 request) freshness check + refresh, run AFTER a cache-hit
 * response has already been returned to the caller — never awaited on the
 * read path (closeout brief item 1). If WB's `lastupdated` still matches
 * what's cached, nothing else happens. If it changed, this does one real
 * `fetchSeries` call so the NEXT reader gets the new value; this reader
 * still got the (possibly one-cycle-stale) cached value, which is the
 * documented trade-off.
 */
export async function revalidateInBackground(
  db: Db,
  wb: WbClient,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  from: string,
  to: string,
  frequency: WbFrequency,
  cacheRows: CacheRow[]
): Promise<void> {
  const key = revalidationKey(datasetId, indicatorCode, iso3s, frequency);
  if (inFlightRevalidations.has(key)) return;
  inFlightRevalidations.add(key);
  try {
    const currentLastUpdated = await tryFetchLastUpdated(
      wb,
      datasetId,
      indicatorCode,
      iso3s[0]!,
      frequency
    );
    if (currentLastUpdated === "unreachable") return;
    const isCurrent = cacheRows.every((row) => row.wbLastUpdated === currentLastUpdated);
    if (isCurrent) return;

    const { rows, lastUpdated } = await wb.fetchSeries(iso3s, indicatorCode, {
      dateRange: `${from}:${to}`,
      perPage: seriesPerPage(iso3s, frequency),
      frequency,
      sourceId: datasetId,
    });
    const obsRows = buildObsRows(rows, datasetId, indicatorCode, frequency);
    await persistFetch(
      db,
      datasetId,
      indicatorCode,
      iso3s,
      from,
      to,
      frequency,
      obsRows,
      lastUpdated,
      new Date()
    );
  } finally {
    inFlightRevalidations.delete(key);
  }
}

/**
 * Read-through cache keyed by the WB's lastupdated stamp and requested frequency.
 * Period values are lexically chronological within one frequency (e.g. 2026M02).
 */
export async function getSeries(
  db: Db,
  wb: WbClient,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  periodStart: string | number,
  periodEnd: string | number,
  requestedFrequency?: WbFrequency
): Promise<SeriesResult> {
  const frequency =
    requestedFrequency ?? (await highestResolutionFrequency(db, datasetId, indicatorCode));
  const from = String(periodStart);
  const to = String(periodEnd);
  const rawCacheRows = await db
    .select({
      iso3: seriesCache.iso3,
      wbLastUpdated: seriesCache.wbLastUpdated,
      fetchedAt: seriesCache.fetchedAt,
      periodStart: seriesCache.periodStart,
      periodEnd: seriesCache.periodEnd,
    })
    .from(seriesCache)
    .where(
      and(
        eq(seriesCache.indicatorCode, indicatorCode),
        eq(seriesCache.datasetId, datasetId),
        eq(seriesCache.frequency, frequency),
        inArray(seriesCache.iso3, iso3s)
      )
    );
  // iso3 is only nullable in the schema to admit a zero-dimension FRED row
  // (this function is WB-only) — the `inArray(seriesCache.iso3, iso3s)`
  // filter above already guarantees every returned row has one; this just
  // narrows the type to match.
  const cacheRows = rawCacheRows.filter((row): row is CacheRow => row.iso3 !== null);
  const cacheByIso3 = new Map<string, CacheRow>(cacheRows.map((row) => [row.iso3, row]));
  const cacheCoversAll = iso3s.every((iso3) => {
    const row = cacheByIso3.get(iso3);
    return row && row.periodStart <= from && row.periodEnd >= to;
  });

  if (cacheCoversAll) {
    const oldestFetchedAt = cacheRows.reduce(
      (min, row) => (row.fetchedAt < min ? row.fetchedAt : min),
      cacheRows[0]!.fetchedAt
    );
    if (Date.now() - oldestFetchedAt.getTime() < FRESHNESS_WINDOW_MS) {
      const served = await serveFromCache(
        db,
        datasetId,
        indicatorCode,
        iso3s,
        from,
        to,
        frequency,
        cacheRows[0]?.wbLastUpdated ?? null
      );
      // Fire-and-forget: this must never block or slow down the response
      // that was just served (brief item 1's whole point).
      void revalidateInBackground(
        db,
        wb,
        datasetId,
        indicatorCode,
        iso3s,
        from,
        to,
        frequency,
        cacheRows
      ).catch(() => {
        // Best-effort. A failed background revalidation just leaves the
        // cache as it was; the next stale-window miss will retry for real.
      });
      return served;
    }
  }

  try {
    const { rows, lastUpdated } = await wb.fetchSeries(iso3s, indicatorCode, {
      dateRange: `${from}:${to}`,
      perPage: seriesPerPage(iso3s, frequency),
      frequency,
      sourceId: datasetId,
    });
    const fetchedAt = new Date();
    const obsRows = buildObsRows(rows, datasetId, indicatorCode, frequency);
    await persistFetch(
      db,
      datasetId,
      indicatorCode,
      iso3s,
      from,
      to,
      frequency,
      obsRows,
      lastUpdated,
      fetchedAt
    );
    return result(
      datasetId,
      indicatorCode,
      frequency,
      obsRows.map(({ iso3, period, frequency: observationFrequency, value }) => ({
        iso3,
        period,
        frequency: observationFrequency,
        value,
      })),
      buildAttribution(lastUpdated, fetchedAt),
      false
    );
  } catch (err) {
    if (cacheRows.length > 0) {
      return serveFromCacheStale(
        db,
        datasetId,
        indicatorCode,
        iso3s,
        from,
        to,
        frequency,
        cacheRows
      );
    }
    throw new SeriesUnavailableError(indicatorCode, iso3s, err);
  }
}

async function highestResolutionFrequency(
  db: Db,
  datasetId: string,
  indicatorCode: string
): Promise<WbFrequency> {
  // Frequency lives on `indicators` directly now (see schema.ts) — no join
  // to `sources` needed, which also means this is no longer WB-source-table
  // shaped and generalizes for free.
  const [row] = await db
    .select({ nativeFrequency: indicators.nativeFrequency })
    .from(indicators)
    .where(
      and(
        eq(indicators.providerId, WORLD_BANK_PROVIDER_ID),
        eq(indicators.datasetId, datasetId),
        eq(indicators.code, indicatorCode)
      )
    )
    .limit(1);
  return (row?.nativeFrequency as WbFrequency | null) ?? "A";
}

function result(
  datasetId: string,
  indicatorCode: string,
  frequency: Frequency,
  observations: SeriesObservation[],
  attribution: Attribution,
  stale: boolean,
  staleAgeMs?: number
): SeriesResult {
  return {
    datasetId,
    indicatorCode,
    frequency,
    periodFormat: periodFormat(frequency),
    observations,
    attribution,
    stale,
    staleAgeMs,
  };
}

async function tryFetchLastUpdated(
  wb: WbClient,
  datasetId: string,
  indicatorCode: string,
  iso3: string,
  frequency: WbFrequency
) {
  try {
    return await wb.fetchLastUpdated(indicatorCode, iso3, frequency, datasetId);
  } catch (err) {
    if (err instanceof WbApiError) return "unreachable" as const;
    throw err;
  }
}

async function queryObservations(
  db: Db,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  from: string,
  to: string,
  frequency: Frequency
): Promise<SeriesObservation[]> {
  const rows = await db
    .select({
      iso3: observations.iso3,
      period: observations.period,
      frequency: observations.frequency,
      value: observations.value,
    })
    .from(observations)
    .where(
      and(
        eq(observations.indicatorCode, indicatorCode),
        eq(observations.datasetId, datasetId),
        inArray(observations.iso3, iso3s),
        eq(observations.frequency, frequency),
        gte(observations.period, from),
        lte(observations.period, to)
      )
    );
  // iso3 is only nullable in the schema to admit a zero-dimension FRED row
  // (this function is WB-only) — the `inArray(observations.iso3, iso3s)`
  // filter above already guarantees every returned row has one.
  return rows
    .filter((row): row is typeof row & { iso3: string } => row.iso3 !== null)
    .map((row) => ({ ...row, frequency: row.frequency as Frequency }));
}

async function serveFromCache(
  db: Db,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  from: string,
  to: string,
  frequency: Frequency,
  wbLastUpdated: string | null
) {
  return result(
    datasetId,
    indicatorCode,
    frequency,
    await queryObservations(db, datasetId, indicatorCode, iso3s, from, to, frequency),
    buildAttribution(wbLastUpdated, new Date()),
    false
  );
}

async function serveFromCacheStale(
  db: Db,
  datasetId: string,
  indicatorCode: string,
  iso3s: string[],
  from: string,
  to: string,
  frequency: Frequency,
  cacheRows: CacheRow[]
) {
  const oldestFetch = cacheRows.reduce(
    (min, row) => (row.fetchedAt < min ? row.fetchedAt : min),
    cacheRows[0]!.fetchedAt
  );
  return result(
    datasetId,
    indicatorCode,
    frequency,
    await queryObservations(db, datasetId, indicatorCode, iso3s, from, to, frequency),
    buildAttribution(cacheRows[0]?.wbLastUpdated ?? null, oldestFetch),
    true,
    Date.now() - oldestFetch.getTime()
  );
}
