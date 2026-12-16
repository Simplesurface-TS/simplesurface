import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import type { Db } from "../db.js";
import { WORLD_BANK_PROVIDER_ID } from "../provider.js";
import { countries, indicatorCoverage, indicators } from "../schema.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import { WbNotFoundError, type WbClient } from "../wb/client.js";
import { resolveObservationIso3, type WbObservationRow } from "../wb/types.js";

export interface WarmCoverageOptions {
  /** How many indicators to warm concurrently (WB-side concurrency is separately capped in WbClient). */
  concurrency?: number;
  /** Skip indicators whose coverage rows were all warmed within this many days. */
  resumeWithinDays?: number;
  /** Warm only one dataset's indicators (useful for a scoped or resumed run). */
  datasetId?: string;
  onProgress?: (done: number, total: number, code: string) => void;
  onError?: (code: string, err: unknown) => void;
}

export interface WarmCoverageResult {
  indicatorsWarmed: number;
  indicatorsSkipped: number;
  indicatorsFailed: number;
  coverageRowsUpserted: number;
  failedCodes: string[];
  /** Newly confirmed-dead this run (closeout brief item 4) — never served by WB at any source filter. */
  indicatorsMarkedMissing: number;
  /** Previously confirmed-dead, now warming successfully again — self-corrects the other direction. */
  indicatorsRestored: number;
}

/**
 * Collapses `mrv=5`'s multiple rows per country into the one coverage row the
 * schema wants: `hasData` is true if ANY of the returned periods has a
 * non-null value (not just the newest), and `latestPeriod` is the most
 * recent period that actually HAS one — not simply the newest period WB
 * returned. `mrv=1`'s single newest period is frequently null for an
 * indicator on a reporting lag, which is most of them early in a year; that
 * used to mean `hasData=false` alongside a very real `latestPeriod`, an
 * internally-contradictory row (brief §1).
 *
 * Groups by `resolveObservationIso3`, not the raw `countryiso3code` field —
 * GEM (source 15) leaves that field empty, which used to make every one of
 * its rows silently disappear here with no error (coverage brief §1a). This
 * does not filter out WB aggregates (e.g. GEM's "AME" / Advanced Economies);
 * that filtering needs the DB's `countries` table and happens in the caller.
 */
export function summarizeCoverageByCountry(
  rows: WbObservationRow[]
): Map<string, { hasData: boolean; latestPeriod: string | null }> {
  const byCountry = new Map<string, WbObservationRow[]>();
  for (const row of rows) {
    const iso3 = resolveObservationIso3(row);
    if (!iso3) continue;
    const existing = byCountry.get(iso3);
    if (existing) existing.push(row);
    else byCountry.set(iso3, [row]);
  }

  const summary = new Map<string, { hasData: boolean; latestPeriod: string | null }>();
  for (const [iso3, countryRows] of byCountry) {
    const withValue = countryRows.filter((r) => r.value !== null);
    if (withValue.length === 0) {
      summary.set(iso3, { hasData: false, latestPeriod: null });
      continue;
    }
    // WB period strings (e.g. "2023", "2023Q1", "2023M01") sort correctly as
    // plain strings within one indicator's fixed format.
    const latest = withValue.reduce((a, b) => (b.date > a.date ? b : a));
    summary.set(iso3, { hasData: true, latestPeriod: latest.date });
  }
  return summary;
}

/**
 * For each default-corpus indicator, one country/all?mrv=5 request warms
 * indicator_coverage. Resumable: indicators already warmed within resumeWithinDays
 * are skipped, so a killed run can be restarted without redoing finished work.
 */
export async function warmCoverage(
  db: Db,
  wb: WbClient,
  opts: WarmCoverageOptions = {}
): Promise<WarmCoverageResult> {
  const concurrency = opts.concurrency ?? 8;
  const resumeWithinDays = opts.resumeWithinDays ?? 7;

  // No `frequency` param: WB's data endpoint returns zero rows when both
  // `mrv` and `frequency` are set (confirmed live for QPSD/source 20, coverage
  // brief §1b) — the annual-collapsed default view is what "does this country
  // have any data" needs anyway. `getSeries`/`fetchSeries` (the actual series
  // fetch) still passes frequency and must not be changed to match.
  //
  // Also includes confirmed-missing indicators (closeout brief item 4) even
  // though they're currently `inDefaultCorpus = false` — otherwise, once
  // marked dead, an indicator would never be selected here again and could
  // never self-correct back if WB starts serving it. A WbNotFoundError
  // deletes its `indicator_coverage` rows (see below), so it never matches
  // `recentlyWarmed` either — it's retried on every run, same as any other
  // never-successfully-warmed indicator.
  const corpusOrMissingFilter = or(
    eq(indicators.inDefaultCorpus, true),
    isNotNull(indicators.wbConfirmedMissingAt)
  );
  const defaultCorpus = await db
    .select({
      code: indicators.code,
      datasetId: indicators.datasetId,
    })
    .from(indicators)
    .where(
      opts.datasetId
        ? and(corpusOrMissingFilter, eq(indicators.datasetId, opts.datasetId))
        : corpusOrMissingFilter
    );

  // GEM (source 15) resolves some rows to a WB aggregate code via country.id
  // fallback (e.g. "AME" / Advanced Economies) rather than a real country —
  // syntactically ISO3-shaped, but not a country. Such codes aren't in this
  // table, so writing a coverage row for one would violate indicator_coverage's
  // FK on countries.iso3; more importantly it would assert per-country coverage
  // for something that isn't a country (coverage brief §1a). Filtering against
  // the real, non-aggregate set here — rather than relaxing the FK — keeps that
  // assertion honest.
  const realCountries = await db
    .select({ iso3: countries.iso3 })
    .from(countries)
    .where(eq(countries.isAggregate, false));
  const knownCountryIso3s = new Set(realCountries.map((c) => c.iso3));

  const cutoff = new Date(Date.now() - resumeWithinDays * 24 * 60 * 60 * 1000);
  const recentlyWarmed = await db
    .select({
      indicatorCode: indicatorCoverage.indicatorCode,
      datasetId: indicatorCoverage.datasetId,
    })
    .from(indicatorCoverage)
    .groupBy(indicatorCoverage.datasetId, indicatorCoverage.indicatorCode)
    .having(sql`min(${indicatorCoverage.warmedAt}) > ${cutoff}`);
  const warmedSet = new Set(recentlyWarmed.map((r) => `${r.datasetId}:${r.indicatorCode}`));

  const toWarm = defaultCorpus.filter((i) => !warmedSet.has(`${i.datasetId}:${i.code}`));
  let done = 0;
  let rowsUpserted = 0;
  let failed = 0;
  let markedMissing = 0;
  let restored = 0;
  const failedCodes: string[] = [];

  await mapWithConcurrency(toWarm, concurrency, async ({ code, datasetId }) => {
    try {
      const rows = await wb.fetchMrv(code, { sourceId: datasetId, mrv: 5 });
      const warmedAt = new Date();
      const byCountry = summarizeCoverageByCountry(rows);
      const coverageRows = Array.from(byCountry.entries())
        .filter(([iso3]) => knownCountryIso3s.has(iso3))
        .map(([iso3, { hasData, latestPeriod }]) => ({
          providerId: WORLD_BANK_PROVIDER_ID,
          indicatorCode: code,
          datasetId,
          iso3,
          // dimensionHash (a PK column) is generated from this — leaving it
          // at the schema's bare `{}` default would collide every country
          // onto the same coverage row instead of keeping them distinct.
          dimensions: { iso3 },
          latestPeriod,
          hasData,
          warmedAt,
        }));

      if (coverageRows.length > 0) {
        await db
          .insert(indicatorCoverage)
          .values(coverageRows)
          .onConflictDoUpdate({
            target: [
              indicatorCoverage.providerId,
              indicatorCoverage.datasetId,
              indicatorCoverage.indicatorCode,
              indicatorCoverage.dimensionHash,
            ],
            set: {
              latestPeriod: sql`excluded.latest_period`,
              hasData: sql`excluded.has_data`,
              warmedAt: sql`excluded.warmed_at`,
            },
          });
        rowsUpserted += coverageRows.length;
      }

      // Closeout brief item 4, self-correcting direction: a successful warm
      // for an indicator previously confirmed-missing means WB is serving it
      // again — restore it rather than leaving it excluded forever on the
      // strength of a since-reversed WB response. Scoped by
      // `wbConfirmedMissingAt IS NOT NULL` so this UPDATE is a no-op (and
      // cheap) for the overwhelming majority of indicators that were never
      // marked missing.
      const restoredRows = await db
        .update(indicators)
        .set({ wbConfirmedMissingAt: null, inDefaultCorpus: true })
        .where(
          and(
            eq(indicators.datasetId, datasetId),
            eq(indicators.code, code),
            isNotNull(indicators.wbConfirmedMissingAt)
          )
        )
        .returning({ code: indicators.code });
      restored += restoredRows.length;
    } catch (err) {
      // A single indicator's transient failure (e.g. a flaky WB response) must
      // not abort the whole warm pass. It stays outside indicator_coverage's
      // "warmed within N days" set, so the next resumable run retries it.
      // Existing rows are left as-is — a transient failure says nothing about
      // whether they're still accurate, and overwriting good data on a mere
      // timeout would be worse than leaving it.
      //
      // A WbNotFoundError is different: `fetchMrv` already retried once
      // without the source hint (coverage brief §1c — some catalogued
      // sources, e.g. IDS/source 6, reject `&source=` on this endpoint even
      // for real indicators), so this means WB confirmed the indicator
      // genuinely doesn't exist at all. Retrying again will never succeed, so
      // any STALE row from before that fix existed would sit there forever
      // self-contradicting has_data/latest_period (brief §1's own invariant).
      // Delete it instead — "no row" is what search()'s availability logic
      // already treats as honestly unknown, which is what this genuinely is.
      //
      // Closeout brief item 4: the same definitive not-found also means this
      // indicator can never return data, and it's inflating the advertised
      // corpus count for nothing — exclude it from the default corpus too.
      // `syncCatalog` checks `wbConfirmedMissingAt` before it overwrites
      // `inDefaultCorpus`, so a routine resync won't quietly undo this.
      if (err instanceof WbNotFoundError) {
        await db
          .delete(indicatorCoverage)
          .where(
            and(
              eq(indicatorCoverage.datasetId, datasetId),
              eq(indicatorCoverage.indicatorCode, code)
            )
          );
        await db
          .update(indicators)
          .set({ wbConfirmedMissingAt: new Date(), inDefaultCorpus: false })
          .where(and(eq(indicators.datasetId, datasetId), eq(indicators.code, code)));
        markedMissing++;
      }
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
    coverageRowsUpserted: rowsUpserted,
    failedCodes,
    indicatorsMarkedMissing: markedMissing,
    indicatorsRestored: restored,
  };
}
