"use client";

/** A bench workspace's counts ("N files · M chats"), read when it changes and again when a turn or job ends. */

import { useEffect, useState } from "react";

import { getBenchWorkspaceCounts } from "./bench-api";

export type WorkspaceCounts = { files: number; chats: number };

/** The current workspace's counts: read when it changes and again when a turn or job ends (`busy` goes false). */
export function useWorkspaceCounts(
  workspaceId: string | null,
  busy: boolean
): WorkspaceCounts | null {
  const [counts, setCounts] = useState<WorkspaceCounts | null>(null);
  useEffect(() => {
    setCounts(null);
  }, [workspaceId]);
  useEffect(() => {
    if (!workspaceId || busy) return;
    let alive = true;
    getBenchWorkspaceCounts(workspaceId)
      .then((c) => {
        if (alive) setCounts(c);
      })
      .catch(() => {
        // Counts are a courtesy: the control still works without them.
      });
    return () => {
      alive = false;
    };
  }, [workspaceId, busy]);
  return counts;
}
