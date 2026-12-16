"use client";

/**
 * Sprint 17.4.2 — workspace folder API client.
 *
 * Per-user folders that group workspaces in the dnd-kit sidebar.
 * 1-level nesting (Joshua Option B): folders contain workspaces,
 * not other folders.
 */

import { apiFetch } from "./api";
import type { WorkspaceFolder } from "@simplesurface/shared";

export async function createFolder(name: string): Promise<WorkspaceFolder> {
  return apiFetch<WorkspaceFolder>("/folders", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function renameFolder(id: string, name: string): Promise<WorkspaceFolder> {
  return apiFetch<WorkspaceFolder>(`/folders/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export async function deleteFolder(id: string): Promise<void> {
  await apiFetch<void>(`/folders/${id}`, { method: "DELETE" });
}

export async function reorderFolders(orderedIds: string[]): Promise<void> {
  await apiFetch<void>("/folders/reorder", {
    method: "POST",
    body: JSON.stringify({ orderedIds }),
  });
}
