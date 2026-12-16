"use client";

/**
 * useBackfillSnapshotMutation — Sources Phase 1.7 (2026-05-21).
 *
 * Lazy-fetch the missing body_text for a `type='web_url'` source
 * via POST /workspaces/:wsid/sources/:sid/snapshot. Called by the
 * WebUrlSourceRenderer when it mounts against a row whose
 * `body_text` is null.
 *
 * Idempotent at the server layer: if body_text was already set
 * (eager-write or prior backfill) the route returns the existing
 * row without re-fetching. The hook is therefore safe to call
 * unconditionally — including under React StrictMode's
 * double-invocation — but the renderer guards via a useRef anyway
 * to avoid sending two requests in quick succession.
 *
 * Errors:
 *   - 422 not_a_web_source / missing_url — should never reach the
 *     renderer (the dispatcher only mounts WebUrlSourceRenderer
 *     for web_url rows with reference.url set); surface as a
 *     hard error.
 *   - 502 scrape_failed — Firecrawl failure. The renderer offers
 *     a retry button.
 *   - 401/403 — editor role required; viewer-only analysts see a
 *     hard error.
 */

import { useCallback, useState } from "react";

import { apiFetch } from "@/lib/api";
import { replaceCachedSource, type SourceData } from "./useSourceById";

export interface UseBackfillSnapshotMutationResult {
  /** Fire the backfill. Resolves with the updated source row. */
  fetch: (workspaceId: string, sourceId: string) => Promise<SourceData>;
  /** True while the POST is in flight. */
  pending: boolean;
}

export function useBackfillSnapshotMutation(): UseBackfillSnapshotMutationResult {
  const [pending, setPending] = useState(false);
  const fetch = useCallback(async (workspaceId: string, sourceId: string): Promise<SourceData> => {
    setPending(true);
    try {
      const row = await apiFetch<SourceData>(
        `/workspaces/${workspaceId}/sources/${sourceId}/snapshot`,
        { method: "POST" }
      );
      replaceCachedSource(workspaceId, row);
      return row;
    } finally {
      setPending(false);
    }
  }, []);
  return { fetch, pending };
}
