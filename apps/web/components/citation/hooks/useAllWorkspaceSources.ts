"use client";

/**
 * useAllWorkspaceSources — Citation-Parity M2 (2026-05-21).
 *
 * Fetches ALL workspace_sources rows (not just `saved_at IS NOT NULL`,
 * which is what `useWorkspaceSourcesLibrary` does). Backs the
 * SourcePickerPopover so the analyst can pick from every source the
 * workspace has accumulated — skill-scraped, Moe-minted, or
 * analyst-pasted — without first having to pin one.
 *
 * Hits `GET /workspaces/:workspaceId/sources` (no `?saved=true`) —
 * the route already returns the full list ordered by `created_at
 * DESC` in that case (see route header doc).
 *
 * Refetch contract mirrors useWorkspaceSourcesLibrary: on mount, on
 * workspaceId change, and on `sourcesLibraryVersion` bump (which
 * useCreateSourceFromUrl fires after every successful mint). So
 * pasting a new URL into the picker updates the listed-source set
 * for any other open picker in the same workspace.
 */

import { useEffect, useState } from "react";

import { apiFetch } from "@/lib/api";
import { expectArray } from "@/lib/expect-array";
import { useWorkspaceStore } from "@/lib/workspace-store";
import type { SourceData } from "./useSourceById";

interface ListResponse {
  rows: SourceData[];
}

export interface UseAllWorkspaceSourcesResult {
  rows: SourceData[];
  loading: boolean;
  error: Error | null;
}

export function useAllWorkspaceSources(workspaceId: string | null): UseAllWorkspaceSourcesResult {
  const [state, setState] = useState<UseAllWorkspaceSourcesResult>({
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
    apiFetch<ListResponse>(`/workspaces/${workspaceId}/sources`)
      .then((res) => {
        // `apiFetch<T>`'s generic is a compile-time assertion only — a
        // malformed response degrades to [] rather than leaving `rows`
        // undefined for consumers downstream.
        if (!cancelled) {
          setState({
            rows: expectArray<SourceData>(res, "rows", {
              endpoint: `/workspaces/${workspaceId}/sources`,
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
