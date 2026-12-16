/**
 * Scheduled simple.data catalog refresh (closeout brief item 3).
 *
 * Runs `syncCatalog` against the standalone `simple_data` database — fresh
 * indicators, sources, and countries from the World Bank, upserted
 * idempotently. This is the metadata-drift fix: an indicator renamed,
 * deprecated, or newly added to a default-corpus source shows up here.
 *
 * Deliberately does NOT also run `warmCoverage` in the same request. The
 * brief's own §1 measurement — WB taking 50-82s PER REQUEST — means a
 * full-corpus coverage warm is a multi-hour operation (2,366 indicators ÷ 8
 * concurrent ≈ 5+ hours), which cannot complete inside any Cloud Run HTTP
 * request timeout (hard ceiling 3600s) let alone a Cloud Scheduler-sane
 * one. Coverage/series warming is already handled on its own terms: reads
 * self-heal via the 7-day freshness window + background revalidation
 * (series.ts), and `pnpm warm:series` / `pnpm sync:coverage` are separate,
 * long-running, resumable operations meant to be run out-of-band — see
 * docs/runbooks/simple-data-catalog-sync.md. Cramming that into this
 * request would either time out mid-run or silently become the very
 * "endpoint that never returns" class of bug this brief is about avoiding.
 */

import {
  createDb,
  syncCatalog,
  WbClient,
  type CatalogSyncResult,
} from "@simplesurface/simple-data";
import { sql } from "drizzle-orm";

export class CatalogSyncJobUnavailableError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "CatalogSyncJobUnavailableError";
  }
}

export interface CatalogCounts {
  indicators: number;
  defaultCorpus: number;
  countries: number;
  sources: number;
}

export interface CatalogSyncJobResult {
  dryRun: boolean;
  before: CatalogCounts;
  after?: CatalogCounts;
  sync?: CatalogSyncResult;
}

async function snapshotCounts(
  db: Awaited<ReturnType<typeof createDb>>["db"]
): Promise<CatalogCounts> {
  const [row] = await db
    .execute<{
      indicators: number;
      default_corpus: number;
      countries: number;
      sources: number;
    }>(
      sql`SELECT
        (SELECT count(*)::int FROM indicators) AS indicators,
        (SELECT count(*)::int FROM indicators WHERE in_default_corpus = true) AS default_corpus,
        (SELECT count(*)::int FROM countries) AS countries,
        (SELECT count(*)::int FROM sources) AS sources`
    )
    .then((r) => r.rows);
  return {
    indicators: row?.indicators ?? 0,
    defaultCorpus: row?.default_corpus ?? 0,
    countries: row?.countries ?? 0,
    sources: row?.sources ?? 0,
  };
}

export async function runCatalogSyncJob(
  opts: { dryRun?: boolean } = {}
): Promise<CatalogSyncJobResult> {
  const dryRun = opts.dryRun ?? false;
  const url = process.env.SIMPLE_DATA_DATABASE_URL;
  if (!url) {
    throw new CatalogSyncJobUnavailableError(
      "SIMPLE_DATA_DATABASE_URL is not set — the simple.data catalog database is not configured."
    );
  }

  // A dedicated connection for this job's lifetime, not the long-lived
  // request-path singleton in lib/simple-data/catalog.ts — this runs once a
  // month, not per-request, and closes its pool when done rather than
  // holding it open indefinitely.
  const { db, pool } = createDb(url);
  try {
    const before = await snapshotCounts(db);
    if (dryRun) {
      return { dryRun: true, before };
    }

    const wb = new WbClient({ concurrency: 4, maxRetries: 6 });
    let sync: CatalogSyncResult;
    try {
      sync = await syncCatalog(db, wb);
    } catch (err) {
      throw new CatalogSyncJobUnavailableError("simple.data catalog sync failed", err);
    }
    const after = await snapshotCounts(db);
    return { dryRun: false, before, after, sync };
  } finally {
    await pool.end();
  }
}
