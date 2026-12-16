"use client";

/**
 * useWorkspaceSourcesLibrary — Sources Phase 1 (2026-05-20).
 *
 * Fetches the workspace's saved (pinned) source rows. Backs the
 * SourcesGroup section inside the workspace tree.
 *
 * Refetch contract:
 *   - On mount + on `workspaceId` change.
 *   - On `useWorkspaceStore.sourcesLibraryVersion` change — bumped by
 *     `useSaveSourceMutation` after a successful pin / unpin. This
 *     is the cheap cross-component invalidation channel: the
 *     SourcePane (the only mutation site) bumps; the tree's group
 *     (this hook's consumer) refetches automatically.
 *
 * Returns:
 *   - `rows`: list of saved sources, ordered by `saved_at DESC` (the
 *     API guarantees this when `?saved=true`).
 *   - `loading`: true on the initial fetch + during refetches.
 *   - `error`: last fetch error, if any. Cleared on a successful
 *     subsequent fetch.
 *
 * Why not the SWR/react-query route?
 *   The codebase's existing per-source hook (useSourceById) is a
 *   hand-rolled cache + effect; the library hook stays in the same
 *   style for consistency. If we add SWR / Tanstack-Query later,
 *   both hooks migrate together.
 */

import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/api";
import { expectArray } from "@/lib/expect-array";
import { useWorkspaceStore } from "@/lib/workspace-store";
import type { SourceData } from "./useSourceById";

interface ListResponse {
  rows: SourceData[];
}

export interface UseWorkspaceSourcesLibraryResult {
  rows: SourceData[];
  loading: boolean;
  error: Error | null;
}

export function useWorkspaceSourcesLibrary(
  workspaceId: string | null
): UseWorkspaceSourcesLibraryResult {
  const [state, setState] = useState<UseWorkspaceSourcesLibraryResult>({
    rows: [],
    loading: workspaceId !== null,
    error: null,
  });
  const version = useWorkspaceStore((s) => s.sourcesLibraryVersion);

  useEffect(() => {
    if (workspaceId === null) {
      setState({ rows: [], loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    apiFetch<ListResponse>(`/workspaces/${workspaceId}/sources?saved=true`)
      .then((res) => {
        // `apiFetch<T>`'s generic is a compile-time assertion only — a
        // malformed response degrades to [] rather than leaving `rows`
        // undefined for consumers downstream.
        if (!cancelled) {
          setState({
            rows: expectArray<SourceData>(res, "rows", {
              endpoint: `/workspaces/${workspaceId}/sources?saved=true`,
            }),
            loading: false,
            error: null,
          });
        }
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (!cancelled) setState((prev) => ({ ...prev, loading: false, error }));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, version]);

  return state;
}
