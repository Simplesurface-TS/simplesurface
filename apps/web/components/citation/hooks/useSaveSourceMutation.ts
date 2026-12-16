"use client";

/**
 * useSaveSourceMutation — Sources Phase 1 (2026-05-20).
 *
 * Pin / unpin a workspace_sources row. Backs the SourcePane's
 * "Add to library" / "Remove from library" toggle.
 *
 * Two-call shape (`save`, `unsave`) rather than a single `toggle(id,
 * currentState)` because the caller (SourcePane) already reads
 * `saved_at` from the cached source — adding a state-passing
 * indirection inside the hook would duplicate that knowledge.
 *
 * After a successful mutation:
 *   1. The fresh row goes into the useSourceById cache via
 *      replaceCachedSource — so closing + reopening the pane reads
 *      the new state without a refetch.
 *   2. workspace-store's `sourcesLibraryVersion` counter bumps,
 *      driving useWorkspaceSourcesLibrary to refetch — so the tree's
 *      Sources group updates within a tick.
 *
 * Errors:
 *   The API throws via apiFetch's `new Error(message)` shape. Callers
 *   catch and surface via the project's `toast` helper (matches every
 *   other mutation site in this codebase — no in-hook UI dispatch).
 */

import { useState, useCallback } from "react";

import { apiFetch } from "@/lib/api";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { replaceCachedSource, type SourceData } from "./useSourceById";

export interface UseSaveSourceMutationResult {
  /**
   * Pin a source. Returns the fresh row on success. Throws on
   * non-2xx via apiFetch's standard Error shape.
   */
  save: (workspaceId: string, sourceId: string) => Promise<SourceData>;
  /**
   * Unpin a source. Returns the fresh row on success.
   */
  unsave: (workspaceId: string, sourceId: string) => Promise<SourceData>;
  /**
   * `true` while either save or unsave is in flight. Lets the
   * SourcePane disable the toggle to prevent double-clicks.
   */
  pending: boolean;
}

export function useSaveSourceMutation(): UseSaveSourceMutationResult {
  const [pending, setPending] = useState(false);
  const bump = useWorkspaceStore((s) => s.bumpSourcesLibraryVersion);

  const save = useCallback(
    async (workspaceId: string, sourceId: string): Promise<SourceData> => {
      setPending(true);
      try {
        const row = await apiFetch<SourceData>(
          `/workspaces/${workspaceId}/sources/${sourceId}/save`,
          { method: "PUT" }
        );
        replaceCachedSource(workspaceId, row);
        bump();
        return row;
      } finally {
        setPending(false);
      }
    },
    [bump]
  );

  const unsave = useCallback(
    async (workspaceId: string, sourceId: string): Promise<SourceData> => {
      setPending(true);
      try {
        const row = await apiFetch<SourceData>(
          `/workspaces/${workspaceId}/sources/${sourceId}/save`,
          { method: "DELETE" }
        );
        replaceCachedSource(workspaceId, row);
        bump();
        return row;
      } finally {
        setPending(false);
      }
    },
    [bump]
  );

  return { save, unsave, pending };
}
