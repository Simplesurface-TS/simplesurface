"use client";

/**
 * useSourceById — Sprint 16 §3.11.
 *
 * Fetches a single workspace_sources row by id. Backs the SourcePane
 * detail view + the CitationPill hovercard pre-fetch.
 *
 * Cache: a process-wide Map keyed by `${workspaceId}:${sourceId}`.
 * Sprint 16 ship-note: "Sources are immutable from the analyst's POV
 * (skills append new rows on contradiction; old rows stay), so a
 * permanent cache is safe." Sources Phase 1 (2026-05-20) breaks that
 * assumption — pin / unpin mutates `saved_at` on an existing row.
 * To keep the cache honest after a mutation, the save mutation hook
 * (`useSaveSourceMutation`) calls `replaceCachedSource(...)` with the
 * fresh row returned by PUT/DELETE save; consumers re-render via
 * their own state, not via cache invalidation broadcasts (the
 * SourcePane owns the only mutation surface, so a pub-sub layer
 * would be over-engineering for the current call graph).
 */

import { useEffect, useState } from "react";

import { apiFetch } from "../../../lib/api";

export interface SourceData {
  id: string;
  workspace_id: string;
  type: string;
  reference: unknown;
  title: string | null;
  content_hash: string | null;
  retrieved_at: string;
  created_at: string;
  /**
   * Sources Phase 1 — ISO timestamp when the analyst pinned this row
   * to their workspace library, or null if it's ephemeral. The
   * SourcePane reads this to render the pin / unpin toggle state.
   */
  saved_at: string | null;
  /**
   * Sources Phase 1.5 — persisted markdown snapshot for
   * `type='web_url'` rows (capped at the web_search per-source
   * trim, ~2KB). Null for non-web sources and for rows scraped
   * before Phase 1.5 shipped (those get lazily backfilled via the
   * POST /sources/:id/snapshot route — see body_text_fetched_at).
   */
  body_text: string | null;
  /**
   * Sources Phase 1.7 — provenance for body_text.
   *   - null + body_text set → captured at original scrape time
   *     (the SourceData.retrieved_at IS the snapshot date).
   *   - non-null → body_text was filled by a later backfill call;
   *     this is the date that scrape happened. WebUrlSourceRenderer
   *     labels the snapshot block "Snapshot · fetched <date>" to
   *     keep the distinction visible.
   */
  body_text_fetched_at: string | null;
  /**
   * Phase 4 — the source's publication date (ISO), when the provider
   * surfaced one; null otherwise. WebUrlSourceRenderer shows it as
   * "Published <date>" so the analyst can judge freshness. The honest
   * freshness signal — there is no fabricated quality score. Optional
   * on the consumer mirror so pre-Phase-4 fixtures/cached rows that
   * predate the field still typecheck; the API always sends it.
   */
  published_at?: string | null;
  /**
   * Redesign PR-9/13 — source quality tier: 'standard' or 'soft_deny' (a
   * market-research aggregator: usable to reason, never a citation). The
   * SourcePane renders a "reasoning input — not citable" badge for soft-denied
   * rows so the analyst understands why an aggregator isn't a citation.
   * Optional on the consumer mirror so pre-PR-9 cached rows still typecheck.
   */
  quality_tier?: string;
}

const cache = new Map<string, SourceData>();

function cacheKey(workspaceId: string, sourceId: string): string {
  return `${workspaceId}:${sourceId}`;
}

export interface UseSourceByIdResult {
  data: SourceData | null;
  loading: boolean;
  error: Error | null;
}

/**
 * Returns `{ data, loading, error }` for a single source. Pass
 * `sourceId === null` to skip the fetch (useful when the parent
 * component conditionally mounts).
 *
 * Lifecycle:
 *   - On mount with a non-null id and a cache miss: fetches.
 *   - On mount with a cache hit: returns synchronously, no fetch.
 *   - On id change: re-resolves (cache hit or new fetch).
 *   - On unmount mid-fetch: drops the in-flight promise's effect
 *     (no setState on unmounted component).
 */
export function useSourceById(workspaceId: string, sourceId: string | null): UseSourceByIdResult {
  const cached = sourceId ? (cache.get(cacheKey(workspaceId, sourceId)) ?? null) : null;
  const [state, setState] = useState<UseSourceByIdResult>({
    data: cached,
    loading: sourceId !== null && cached === null,
    error: null,
  });

  useEffect(() => {
    if (sourceId === null) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    const key = cacheKey(workspaceId, sourceId);
    const hit = cache.get(key);
    if (hit) {
      setState({ data: hit, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState({ data: null, loading: true, error: null });
    apiFetch<SourceData>(`/workspaces/${workspaceId}/sources/${sourceId}`)
      .then((data) => {
        cache.set(key, data);
        if (!cancelled) setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!cancelled) setState({ data: null, loading: false, error });
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, sourceId]);

  return state;
}

/**
 * Sources Phase 1 — replace a cached source row after a mutation
 * (pin / unpin / future field edits). Called from
 * `useSaveSourceMutation` with the fresh row the API returns.
 *
 * Does NOT broadcast to existing hook consumers — they keep rendering
 * the data they last received from useSourceById. Re-mounting the
 * SourcePane (close + reopen) pulls the updated row from the cache.
 * For Phase 1 the only consumer that needs immediate-update behavior
 * is the SourcePane itself, which manages its own optimistic local
 * state on top of the cached row.
 */
export function replaceCachedSource(workspaceId: string, source: SourceData): void {
  cache.set(cacheKey(workspaceId, source.id), source);
}

/**
 * Test-only — clears the in-memory cache between cases.
 */
export function _resetSourceByIdCache(): void {
  cache.clear();
}
