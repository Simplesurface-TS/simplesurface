"use client";

/**
 * Sprint 17.4.1 — POST /workspaces/reorder client wrapper.
 * Sprint 17.4.2 — extended with optional folderId scope.
 *
 * Sends the dragged-out new order to the server and returns once
 * the server confirms (204 No Content). The sidebar applies the new
 * order LOCALLY before calling this — so a successful POST is just
 * a confirmation that the server now agrees, and a failed POST
 * triggers `commandsStore.invalidateWorkspaces()` to roll back to
 * the server's truth.
 *
 * # folderId semantics (Sprint 17.4.2)
 *
 *   - `undefined` (omitted) — only positions are updated; existing
 *     folder assignments are left alone. Used for pure within-list
 *     reorders that don't change folder membership.
 *   - `null` (explicit) — positions updated AND folder_id cleared
 *     (workspaces moved to top-level loose). Used for drags from
 *     inside a folder out to the top level.
 *   - uuid — positions updated AND folder_id set to that uuid.
 *     Used for drags into a folder OR within a folder.
 */

import { apiFetch } from "./api";
import type { ReorderWorkspacesV2Input } from "@simplesurface/shared";

export async function reorderWorkspaces(
  orderedIds: string[],
  folderId?: string | null
): Promise<void> {
  const body: ReorderWorkspacesV2Input = {
    orderedIds,
    ...(folderId !== undefined ? { folderId } : {}),
  };
  await apiFetch<void>("/workspaces/reorder", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
