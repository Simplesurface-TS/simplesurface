import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { buildAttribution } from "../attribution.js";
import type { Db } from "../db.js";
import { FRED_PROVIDER_ID } from "../provider.js";
import { indicators, observations, seriesCache } from "../schema.js";
import { FRESHNESS_WINDOW_MS, SeriesUnavailableError, type SeriesResult } from "../series.js";
import type { FredClient } from "./client.js";
import { fredAttributionText, parseObservationValue } from "./normalize.js";
import type { FredFrequency, FredObservationRow } from "./types.js";

/**
 * A FRED series is a complete key on its own — zero- or one-dimensional
 * (`indicators.dimensions` is either `{}` or `{iso3}`), never the per-country
 * loop `getSeries` (series.ts, WB-only) needs. No background revalidation
 * (contrast `revalidateInBackground`) — a fixed freshness window is the v1
 * cut for this provider; add live-staleness sophistication later only if
 * FRED series prove to go stale in a way that matters in practice (Gate 4).
 */

interface FredIndicatorRow {
  dimensions: { iso3?: string };
  nativeFrequency: string;
  name: string;
}

async function loadIndicatorRow(
  db: Db,
  datasetId: string,
  code: string
): Promise<FredIndicatorRow | null> {
  const [row] = await db
    .select({
      dimensions: indicators.dimensions,
      nativeFrequency: indicators.nativeFrequency,
      name: indicators.name,
    })
    .from(indicators)
    .where(
      and(
        eq(indicators.providerId, FRED_PROVIDER_ID),
        eq(indicators.datasetId, datasetId),
        eq(indicators.code, code)
      )
    )
    .limit(1);
  return (row as FredIndicatorRow | undefined) ?? null;
}

interface FredCacheRow {
  fetchedAt: Date;
  periodStart: string;
  periodEnd: string;
  lastUpdated: string | null;
}

async function loadCacheRow(
  db: Db,
  datasetId: string,
  code: string,
  frequency: string
): Promise<FredCacheRow | null> {
  const [row] = await db
    .select({
      fetchedAt: seriesCache.fetchedAt,
      periodStart: seriesCache.periodStart,
      periodEnd: seriesCache.periodEnd,
      lastUpdated: seriesCache.wbLastUpdated,
    })
    .from(seriesCache)
    .where(
      and(
        eq(seriesCache.providerId, FRED_PROVIDER_ID),
        eq(seriesCache.datasetId, datasetId),
        eq(seriesCache.indicatorCode, code),
        eq(seriesCache.frequency, frequency)
      )
    )
    .limit(1);
  return row ?? null;
}

async function queryFredObservations(
  db: Db,
  datasetId: string,
  code: string,
  from: string,
  to: string
) {
  const rows = await db
    .select({ period: observations.period, value: observations.value })
    .from(observations)
    .where(
      and(
        eq(observations.providerId, FRED_PROVIDER_ID),
        eq(observations.datasetId, datasetId),
        eq(observations.indicatorCode, code),
        gte(observations.period, from),
        lte(observations.period, to)
      )
    )
    .orderBy(observations.period);
  return rows;
}

async function persistFredFetch(
  db: Db,
  datasetId: string,
  code: string,
  dimensions: { iso3?: string },
  boundIso3: string | null,
  frequency: string,
  rows: FredObservationRow[],
  lastUpdated: string | null,
  from: string,
  to: string,
  fetchedAt: Date
): Promise<void> {
  if (rows.length > 0) {
    await db
      .insert(observations)
      .values(
        rows.map((row) => ({
          providerId: FRED_PROVIDER_ID,
          indicatorCode: code,
          datasetId,
          iso3: boundIso3,
          dimensions,
          period: row.date,
          frequency,
          value: parseObservationValue(row.value),
        }))
      )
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
    .values({
      providerId: FRED_PROVIDER_ID,
      indicatorCode: code,
      datasetId,
      iso3: boundIso3,
      dimensions,
      frequency,
      wbLastUpdated: lastUpdated,
      fetchedAt,
      periodStart: from,
      periodEnd: to,
    })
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
 * Which of these FRED codes are already reachable through our own ranked
 * search — the default-corpus, non-archived subset `search/index.ts` draws
 * candidates from. The FRED-live escape hatch (`searchFredLive`,
 * `apps/api/src/lib/simple-data/catalog.ts`) claims its results are "outside
 * our catalog, not ranked with the results above"; a code that's actually a
 * default-corpus catalog member makes that claim false, not just imprecise —
 * the panel would tell the user we don't hold a series we do (CPO review,
 * 2026-08-23, `GFDEBTN`). A non-default-corpus catalog row is left alone: it
 * genuinely isn't reachable through the ranked search either, so showing it
 * here doesn't contradict the label.
 */
export async function findCatalogedFredCodes(db: Db, codes: string[]): Promise<Set<string>> {
  if (codes.length === 0) return new Set();
  const rows = await db
    .select({ code: indicators.code })
    .from(indicators)
    .where(
      and(
        eq(indicators.providerId, FRED_PROVIDER_ID),
        inArray(indicators.code, codes),
        eq(indicators.inDefaultCorpus, true),
        eq(indicators.isArchived, false)
      )
    );
  return new Set(rows.map((r) => r.code));
}

/**
 * Reads a FRED series, cache-first. `periodStartYear`/`periodEndYear` match
 * the API layer's existing year-only query shape (`start_year`/`end_year`,
 * `routes/data/index.ts`) — converted here to the full ISO dates FRED's
 * `/series/observations` actually wants, since FRED (unlike WB) has no
 * year-range convention of its own.
 */
export async function getFredSeries(
  db: Db,
  fred: FredClient,
  datasetId: string,
  code: string,
  periodStartYear: string,
  periodEndYear: string
): Promise<SeriesResult> {
  const indicator = await loadIndicatorRow(db, datasetId, code);
  if (!indicator) {
    throw new SeriesUnavailableError(code, [], undefined, "FRED");
  }
  const boundIso3 = indicator.dimensions.iso3 ?? null;
  const frequency = indicator.nativeFrequency as FredFrequency;
  const from = `${periodStartYear}-01-01`;
  const to = `${periodEndYear}-12-31`;

  const cached = await loadCacheRow(db, datasetId, code, frequency);
  const cacheIsFresh =
    cached !== null &&
    cached.periodStart <= from &&
    cached.periodEnd >= to &&
    Date.now() - cached.fetchedAt.getTime() < FRESHNESS_WINDOW_MS;

  if (cacheIsFresh) {
    const rows = await queryFredObservations(db, datasetId, code, from, to);
    return buildResult(
      datasetId,
      code,
      frequency,
      rows,
      boundIso3,
      cached.lastUpdated,
      false,
      indicator.name
    );
  }

  try {
    const [meta, rawObservations] = await Promise.all([
      fred.fetchSeries(code),
      fred.fetchObservations(code, { observationStart: from, observationEnd: to }),
    ]);
    const fetchedAt = new Date();
    // FRED's last_updated carries a time component ("2026-08-15 08:15:02-05")
    // the reused wb_last_updated DATE column can't hold — date-only is
    // enough for the freshness comparison this column exists for.
    const lastUpdatedDate = meta.last_updated.slice(0, 10);
    await persistFredFetch(
      db,
      datasetId,
      code,
      indicator.dimensions,
      boundIso3,
      frequency,
      rawObservations,
      lastUpdatedDate,
      from,
      to,
      fetchedAt
    );
    return buildResult(
      datasetId,
      code,
      frequency,
      rawObservations.map((row) => ({ period: row.date, value: parseObservationValue(row.value) })),
      boundIso3,
      lastUpdatedDate,
      false,
      meta.title
    );
  } catch (err) {
    if (cached) {
      const rows = await queryFredObservations(db, datasetId, code, from, to);
      return buildResult(
        datasetId,
        code,
        frequency,
        rows,
        boundIso3,
        cached.lastUpdated,
        true,
        indicator.name,
        Date.now() - cached.fetchedAt.getTime()
      );
    }
    throw new SeriesUnavailableError(code, boundIso3 ? [boundIso3] : [], err, "FRED");
  }
}

function buildResult(
  datasetId: string,
  code: string,
  frequency: FredFrequency,
  rows: { period: string; value: number | null }[],
  boundIso3: string | null,
  lastUpdated: string | null,
  stale: boolean,
  title: string,
  staleAgeMs?: number
): SeriesResult {
  return {
    datasetId,
    indicatorCode: code,
    frequency,
    periodFormat: "YYYY-MM-DD",
    observations: rows.map((row) => ({
      iso3: boundIso3,
      period: row.period,
      frequency,
      value: row.value,
    })),
    attribution: { ...buildAttribution(lastUpdated), text: fredAttributionText(code, title) },
    stale,
    staleAgeMs,
  };
}
