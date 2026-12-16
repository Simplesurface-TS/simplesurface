"use client";

/**
 * useCreateSourceFromUrl — Citation-Parity M2 (2026-05-21).
 *
 * POST /workspaces/:wsid/sources with { url, title? } — used by the
 * SourcePickerPopover when the analyst pastes a fresh URL into a
 * citation cell. Idempotent on URL at the server: calling with a URL
 * that already has a workspace_sources row returns that existing
 * row, so the FE never needs to "check before creating" — it can
 * just POST.
 *
 * Server-side route: `apps/api/src/routes/workspaces/workspace-sources.ts`
 * (POST /workspaces/:workspaceId/sources). Mirrors the Moe
 * `mint_source_for_url` tool — both write through the same
 * `findOrCreateSourceByUrl` knowledge-layer call.
 *
 * Errors:
 *   - 400 invalid URL / title — surface verbatim; the picker shows the
 *     validation message inline
 *   - 401/403 — viewer-role analysts can't mint sources; render a
 *     hard error (the affordance shouldn't be reachable in that case
 *     but defense-in-depth)
 *   - 5xx — network blip; the popover offers retry
 *
 * Sibling cache: also bumps `sourcesLibraryVersion` on success so the
 * library group in the workspace tree refetches and picks up the new
 * row immediately. Matches the pattern in useSaveSourceMutation.
 */

import { useCallback, useState } from "react";

import { apiFetch } from "@/lib/api";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { replaceCachedSource, type SourceData } from "./useSourceById";

export interface UseCreateSourceFromUrlResult {
  /**
   * Fire the mint. Resolves with the workspace_sources row (either
   * the freshly inserted one, or an existing row with the same URL).
   * The picker treats both cases identically — same row id, same
   * citation cell can reference it.
   */
  create: (workspaceId: string, args: { url: string; title?: string }) => Promise<SourceData>;
  /** True while the POST is in flight. */
  pending: boolean;
}

export function useCreateSourceFromUrl(): UseCreateSourceFromUrlResult {
  const [pending, setPending] = useState(false);
  const bumpLibrary = useWorkspaceStore((s) => s.bumpSourcesLibraryVersion);
  const create = useCallback(
    async (workspaceId: string, args: { url: string; title?: string }): Promise<SourceData> => {
      setPending(true);
      try {
        const row = await apiFetch<SourceData>(`/workspaces/${workspaceId}/sources`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(args),
        });
        replaceCachedSource(workspaceId, row);
        // Tree's library group refetch picks up the new row.
        bumpLibrary();
        return row;
      } finally {
        setPending(false);
      }
    },
    [bumpLibrary]
  );
  return { create, pending };
}
