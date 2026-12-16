import { sql } from "drizzle-orm";
import type { Db } from "./db.js";

/**
 * Backs the pane's Browse tab (Gate 4) — "doors by intent, not by source":
 * FRED's release enumeration and WB's topic enumeration, each with a series
 * count, so an analyst can browse a publication or subject area instead of
 * only ever starting from a search term.
 */

export interface BrowseFredRelease {
  releaseId: string;
  releaseName: string;
  seriesCount: number;
}

/**
 * FRED release metadata is denormalized onto each admitted `indicators` row
 * (`dataset_id`/`dataset_name` — see `sync/fred-catalog.ts`'s
 * `buildFredIndicatorRow`) rather than living in its own table: `sources` is
 * WB-only (`sync/catalog.ts`'s `upsertSources`), and `syncFredCatalog` never
 * writes to it.
 */
export async function listFredReleases(db: Db): Promise<BrowseFredRelease[]> {
  const result = await db.execute<{
    dataset_id: string;
    dataset_name: string;
    series_count: number;
  }>(sql`
    SELECT dataset_id, dataset_name, count(*)::int AS series_count
    FROM indicators
    WHERE provider_id = 'fred' AND is_archived = false
    GROUP BY dataset_id, dataset_name
    ORDER BY dataset_name
  `);
  return result.rows.map((row) => ({
    releaseId: row.dataset_id,
    releaseName: row.dataset_name,
    seriesCount: row.series_count,
  }));
}

export interface BrowseWbTopic {
  topicId: string;
  topicName: string;
  indicatorCount: number;
}

/**
 * `indicators.topics` is a jsonb array of `{id, value}` (WB's classification;
 * FRED rows always carry `topics: []`). Some rows contain a bare `{}`
 * placeholder instead of omitting an untagged slot (see wb/types.ts) —
 * filtered out here rather than surfaced as a nameless topic.
 */
export async function listWbTopics(db: Db): Promise<BrowseWbTopic[]> {
  const result = await db.execute<{
    topic_id: string;
    topic_name: string;
    indicator_count: number;
  }>(sql`
    SELECT t.topic->>'id' AS topic_id, t.topic->>'value' AS topic_name, count(*)::int AS indicator_count
    FROM indicators i, jsonb_array_elements(i.topics) AS t(topic)
    WHERE i.provider_id = 'world-bank'
      AND i.in_default_corpus = true
      AND t.topic->>'id' IS NOT NULL
      AND t.topic->>'value' IS NOT NULL
    GROUP BY t.topic->>'id', t.topic->>'value'
    ORDER BY topic_name
  `);
  return result.rows.map((row) => ({
    topicId: row.topic_id,
    topicName: row.topic_name,
    indicatorCount: row.indicator_count,
  }));
}

export interface CatalogFreshness {
  providerId: string;
  lastSyncedAt: string;
}

/**
 * Gate 5, 5.4 — "as of when" applies to the catalog itself, not just an
 * observation: `sync:fred-catalog` and `sync:catalog` (WB) are both manual
 * CLI runs with no scheduled refresh, so the FRED half has been frozen at
 * whatever date it was last run since — new series never appear,
 * discontinued ones stay listed, titles and spans drift, and nothing in the
 * product said so. Per-provider, not one blended timestamp: WB and FRED sync
 * independently and can drift apart, and a single MAX() across both would
 * read as "fresh" even while one provider's half is stale.
 *
 * `max(synced_at)`, not `min()`: both syncs are full, idempotent walks of
 * their provider (`syncFredCatalog` re-walks every release every run; WB's
 * `syncCatalog` is the equivalent full walk) — a completed run stamps every
 * row it touches with the same timestamp, so the two coincide for a healthy
 * sync. `max()` is the more useful of the two if a run is ever interrupted
 * partway: it reports "the newest thing we know", not "the oldest, possibly
 * because of a stalled run" — read-only surfacing scope for this gate;
 * scheduling the refresh itself is infrastructure, not provenance (see the
 * Gate 5 report for a proposed cadence).
 */
export async function getCatalogFreshness(db: Db): Promise<CatalogFreshness[]> {
  const result = await db.execute<{ provider_id: string; last_synced_at: string }>(sql`
    SELECT provider_id, max(synced_at) AS last_synced_at
    FROM indicators
    WHERE is_archived = false
    GROUP BY provider_id
    ORDER BY provider_id
  `);
  return result.rows.map((row) => ({
    providerId: row.provider_id,
    lastSyncedAt: row.last_synced_at,
  }));
}
