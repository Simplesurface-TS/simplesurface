"use client";

import type { Editor } from "@tiptap/react";
import { markAllSeen } from "./filing-marks";
import { useDocStats } from "./doc-stats";

/**
 * Smart update (filing), in the foot of the editor: "N parts new since you last looked · Mark as seen" (hidden when N is
 * 0) and the plan bar, "k of n parts have material" (hidden when the document has no parts). Both are worked out
 * off the keystroke (./doc-stats.ts).
 */
export function FilingStatus({ editor, readOnly }: { editor: Editor | null; readOnly: boolean }) {
  const stats = useDocStats(editor);
  const s = stats && { fresh: stats.fresh, filled: stats.plan.filled, total: stats.plan.total };
  if (!editor || !s || (s.fresh === 0 && s.total === 0)) return null;
  return (
    <>
      {s.fresh > 0 && (
        <span className="flex items-center gap-1.5 text-accent-amber-dark" data-testid="filing-new">
          <span>
            {s.fresh} {s.fresh === 1 ? "part" : "parts"} new since you last looked
          </span>
          {!readOnly && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={() => markAllSeen(editor)}
                className="underline-offset-2 hover:underline"
              >
                Mark as seen
              </button>
            </>
          )}
        </span>
      )}
      {s.total > 0 && (
        <span data-testid="filing-plan">
          {s.filled} of {s.total} {s.total === 1 ? "part" : "parts"}{" "}
          {s.filled === 1 ? "has" : "have"} material
        </span>
      )}
    </>
  );
}
