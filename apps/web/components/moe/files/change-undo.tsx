"use client";

/**
 * 3.5.12: a change Moe made to a deck can be kept or undone, and the earlier version is kept. On the change card, under
 * its line: Undo brings back the version kept before the change (saved as a new version, "Undone" in Versions, so the
 * change itself is still there), and Put the change back brings the change's own version again. Keeping it is doing
 * nothing. Only while the deck is as the change left it (or as Undo left it): once anything else changed the deck, the
 * card says so and points to Versions, so an Undo here never throws away a later edit unseen.
 */
import { useState } from "react";
import { LINK } from "@/components/moe/lead/styles";
import {
  apiFileVersions,
  apiRestoreFileVersion,
  refusalOf,
  useSlidesLines,
} from "@/lib/api-simpleslides";
import { useWorkspaceStore } from "@/lib/workspace-store";

/** Where the deck is as this card left it: the change applied or undone, and the version it is at. */
type State = { undone: boolean; at: number };

export function ChangeUndo({
  fileId,
  earlier,
  now,
  onChanged,
}: {
  fileId: string;
  /** The version kept before the change. */
  earlier: number;
  /** The version the change saved. */
  now: number;
  /** The deck was restored (the card's pages are then read again). */
  onChanged?: () => void;
}) {
  const t = useSlidesLines();
  const [state, setState] = useState<State>({ undone: false, at: now });
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  const restore = async (to: number, undo: boolean) => {
    if (busy) return;
    setBusy(true);
    setLine(null);
    try {
      // The deck must be where this card left it: the change's version, or the one Undo saved.
      const rows = await apiFileVersions(fileId);
      const current = rows.find((r) => r.current)?.n ?? null;
      if (current !== state.at) {
        setLine(t("undo_stale"));
        return;
      }
      const reply = await apiRestoreFileVersion(fileId, to, undefined, undo);
      setState({ undone: undo, at: reply.n ?? to });
      // The card's own words: Undo names the version it went back to; Put back names the change's.
      setLine(undo ? t("undone", { n: to }) : t("redone", { n: to }));
      onChanged?.();
      try {
        useWorkspaceStore.getState().bumpDocReloadKey(fileId);
      } catch {
        // No workspace page: nothing open to read it again.
      }
    } catch (err) {
      setLine(refusalOf(err).message ?? t("undo_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <p data-testid="moe-file-card-undo" className="text-[12.5px] text-ink-medium">
      {!state.undone ? (
        <button
          type="button"
          data-testid="moe-file-card-undo-button"
          className={LINK}
          disabled={busy}
          title={t("undo_title")}
          onClick={() => void restore(earlier, true)}
        >
          {t("undo")}
        </button>
      ) : (
        <button
          type="button"
          data-testid="moe-file-card-redo-button"
          className={LINK}
          disabled={busy}
          onClick={() => void restore(now, false)}
        >
          {t("redo")}
        </button>
      )}
      {line ? (
        <span role="status" data-testid="moe-file-card-undo-line">
          {" "}
          {line}
        </span>
      ) : null}
    </p>
  );
}
