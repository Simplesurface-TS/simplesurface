import { and, eq, gte } from "drizzle-orm";
import type { Db } from "../db.js";
import { WORLD_BANK_PROVIDER_ID } from "../provider.js";
import { defaultPeriodRange, getSeries } from "../series.js";
import { indicators, seriesCache } from "../schema.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import type { WbClient, WbFrequency } from "../wb/client.js";

/**
 * Search terms shown as clickable examples in the pane's empty state
 * (`apps/web/components/data/simple-data-pane.tsx`'s `JOBS` constant) — the
 * closest thing this product has to a definition of "top concepts" (closeout
 * brief item 1). Kept as a plain literal here rather than importing from the
 * web app (this package doesn't depend on `apps/web`, and duplicating eight
 * short strings is cheaper than introducing that edge).
 */
export const TOP_CONCEPT_SEEDS: readonly string[] = [
  "GDP",
  "population",
  "GDP per capita",
  "inflation",
  "government debt",
  "corruption",
  "GDP per capita, PPP",
  "health spending",
];

export interface WarmSeriesOptions {
  /** How many indicators to warm concurrently. Each call moves a full country×period payload, so this stays lower than warmCoverage's default. */
  concurrency?: number;
  /** Skip indicators whose IND cache row was fetched within this many days — mirrors `FRESHNESS_WINDOW_MS`. */
  resumeWithinDays?: number;
  /** Warm only one dataset's indicators (useful for a scoped or resumed run). */
  datasetId?: string;
  onProgress?: (done: number, total: number, code: string) => void;
  onError?: (code: string, err: unknown) => void;
}

export interface WarmSeriesResult {
  indicatorsWarmed: number;
  indicatorsSkipped: number;
  indicatorsFailed: number;
  failedCodes: string[];
}

const DEFAULT_WARM_COUNTRY = "IND";

/**
 * Primes the series cache for the default country across the default
 * corpus, one `getSeries` call per indicator — the same read-through path a
 * real pane request takes, so a warmed row is indistinguishable from one a
 * user's own click would have produced. Resumable: an indicator whose IND
 * row was fetched within `resumeWithinDays` is skipped, so a killed run can
 * restart without redoing finished work (same shape as `warmCoverage`).
 *
 * This warms ONE country per indicator, not all 217 — WB's per-request
 * latency (50-80s measured, closeout brief item 1) makes a full
 * country-cross-indicator warm a multi-hour operation regardless of
 * implementation. Popular indicators across every country are warmed
 * separately and far more cheaply by batching all 217 countries into a
 * single request per indicator — see `TOP_CONCEPT_SEEDS` /
 * `cli/warm-series.ts`, which does that before calling this.
 */
export async function warmSeriesCache(
  db: Db,
  wb: WbClient,
  opts: WarmSeriesOptions = {}
): Promise<WarmSeriesResult> {
  const concurrency = opts.concurrency ?? 4;
  const resumeWithinDays = opts.resumeWithinDays ?? 7;

  // WB-only (this warms via `getSeries`, which calls `wb.fetchSeries`
  // directly) — FRED indicators are fetched on demand via `getFredSeries`
  // instead of a background warm pass (Gate 4). Without this filter, a
  // FRED default-corpus row would be sent through the WB read path and
  // fail every time now that FRED is a second provider.
  const corpusFilter = opts.datasetId
    ? and(
        eq(indicators.inDefaultCorpus, true),
        eq(indicators.providerId, WORLD_BANK_PROVIDER_ID),
        eq(indicators.datasetId, opts.datasetId)
      )
    : and(eq(indicators.inDefaultCorpus, true), eq(indicators.providerId, WORLD_BANK_PROVIDER_ID));
  // nativeFrequency lives on `indicators` directly now (schema.ts), so this
  // one query replaces what used to be a second lookup against `sources`.
  const defaultCorpus = await db
    .select({
      code: indicators.code,
      datasetId: indicators.datasetId,
      nativeFrequency: indicators.nativeFrequency,
    })
    .from(indicators)
    .where(corpusFilter);

  const cutoff = new Date(Date.now() - resumeWithinDays * 24 * 60 * 60 * 1000);
  const recentlyWarmed = await db
    .select({ indicatorCode: seriesCache.indicatorCode, datasetId: seriesCache.datasetId })
    .from(seriesCache)
    .where(and(eq(seriesCache.iso3, DEFAULT_WARM_COUNTRY), gte(seriesCache.fetchedAt, cutoff)));
  const warmedSet = new Set(recentlyWarmed.map((r) => `${r.datasetId}:${r.indicatorCode}`));

  const toWarm = defaultCorpus.filter((i) => !warmedSet.has(`${i.datasetId}:${i.code}`));
  let done = 0;
  let failed = 0;
  const failedCodes: string[] = [];

  await mapWithConcurrency(toWarm, concurrency, async ({ code, datasetId, nativeFrequency }) => {
    try {
      const frequency = (nativeFrequency as WbFrequency) ?? "A";
      const { from, to } = defaultPeriodRange(frequency);
      await getSeries(db, wb, datasetId, code, [DEFAULT_WARM_COUNTRY], from, to, frequency);
    } catch (err) {
      failed++;
      failedCodes.push(code);
      opts.onError?.(code, err);
    }
    done++;
    opts.onProgress?.(done, toWarm.length, code);
  });

  return {
    indicatorsWarmed: toWarm.length - failed,
    indicatorsSkipped: defaultCorpus.length - toWarm.length,
    indicatorsFailed: failed,
    failedCodes,
  };
}
