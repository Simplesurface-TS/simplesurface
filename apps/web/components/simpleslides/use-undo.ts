/**
 * 3.5.13: every edit keeps a version, with undo. The editor's Undo (its button beside Versions, and Ctrl+Z / ⌘Z outside a
 * text box) brings back the version before the deck's latest one: words typed and not yet saved are saved and their
 * version cut first (endSpell), so a spell of typing is undone whole, as any other change is. The undo is itself a new
 * version ("Undone" in Versions, server-side), so nothing is lost, and Undo again goes one version further back: the
 * hook remembers where its last undo went while the deck is still where that undo left it.
 */
import { useCallback, useRef } from "react";
import type { FileVersionRow, SimpleSlidesChangeReply } from "@simplesurface/shared";
import { apiFileVersions, apiRestoreFileVersion } from "@/lib/api-simpleslides";

/** The version Undo goes back to: the newest one below the deck's version now (or below where the last undo went). */
export function undoTarget(
  rows: readonly Pick<FileVersionRow, "n" | "current">[],
  last: { at: number; to: number } | null
): number | null {
  const current = rows.find((r) => r.current)?.n;
  if (current === undefined) return null;
  const below = last && last.at === current ? last.to : current;
  const older = rows.filter((r) => r.n < below).map((r) => r.n);
  return older.length ? Math.max(...older) : null;
}

export function useUndo(o: {
  fileId: string;
  /** Saves words typed and cuts their version (the viewer's endSpell). */
  beforeUndo: () => Promise<unknown>;
  /** The deck's version now, read after beforeUndo. */
  version: () => number | undefined;
}): () => Promise<SimpleSlidesChangeReply | "nothing"> {
  const last = useRef<{ at: number; to: number } | null>(null);
  const { fileId, beforeUndo, version } = o;
  return useCallback(async () => {
    await beforeUndo();
    const to = undoTarget(await apiFileVersions(fileId), last.current);
    if (to === null) return "nothing";
    const reply = await apiRestoreFileVersion(fileId, to, version(), true);
    last.current = reply.n ? { at: reply.n, to } : null;
    return reply;
  }, [fileId, beforeUndo, version]);
}
