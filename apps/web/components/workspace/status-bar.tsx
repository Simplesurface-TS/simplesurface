"use client";

/**
 * StatusBar — workspace footer.
 *
 * Sprint 25.2 (P3-B) — block counter fixes:
 *
 *   1. Pluralization: "1 blocks" → "1 block" / "3 blocks". Trivial
 *      English fix the legacy code didn't handle.
 *   2. Counter desync: pre-25.2 the counter read `blockCount`, a
 *      separate cached field on the canvas store kept in sync with
 *      `blocks.length` by hand. Joshua's smoke-test caught a drift —
 *      "1 blocks" on screen with 3 artifacts visible. The fix: read
 *      `blocks.length` directly. One source of truth, drift gone.
 *
 * Sprint 41 — workspace-name slot retired here. Sprint 36B had moved
 * the name + inline-rename from the global header to this footer;
 * Sprint 41 lifts it again into the sidebar's top row
 * (SidebarWorkspaceTitle). Identity belongs with workspace
 * navigation. Keeping a copy in the footer too would mean two
 * surfaces for the same affordance, and the sidebar slot is the
 * higher-prominence one analysts already see while picking
 * workspaces. The footer goes back to save status + block count.
 *
 * 2026-05-15 — context-aware left rail. The "Saved" badge + block
 * count both describe the canvas. When the canvas is hidden (user
 * toggled it off, doc-only mode), surfacing canvas-state in the
 * footer is noise: the user is reading/editing a doc and the row
 * advertises a panel they can't see. Gate the canvas badges behind
 * `canvasVisible` so the footer reads as truthful workspace chrome
 * regardless of layout mode.
 *
 * 26 Nov — the Ctrl K / Ctrl M / Ctrl \ chips are gone: the header's
 * buttons already carry each shortcut in their title and aria-label
 * (app-header.tsx), so the chips only repeated them. With the canvas
 * hidden the bar had nothing else to say, so it no longer renders.
 */

import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

export function StatusBar() {
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  const isDirty = useCanvasStore((s) => s.isDirty);
  const isSaving = useCanvasStore((s) => s.isSaving);
  // Go-live hardening — surface a persistent save failure. Pre-fix the
  // bar read only isDirty/isSaving, so a failed save showed a perpetual
  // "Unsaved changes" dot with no error and no way to retry (the debounce
  // only re-fires on the next edit, so a user who stopped editing never
  // recovered). Mirror the doc-store pattern that already surfaces this.
  const saveError = useCanvasStore((s) => s.saveError);
  const saveCanvas = useCanvasStore((s) => s.saveCanvas);
  // Sprint 25.2 (P3-B) — derive count from blocks.length, not the
  // separate `blockCount` field. Selector subscribes to the array
  // reference (which all canvas-store writes mutate together with
  // blockCount today, so render frequency is unchanged).
  const blockCount = useCanvasStore((s) => s.blocks.length);

  const saveStatus = saveError
    ? "Save failed"
    : isSaving
      ? "Saving..."
      : isDirty
        ? "Unsaved changes"
        : "Saved";

  const dotColor = saveError
    ? "bg-semantic-error"
    : isSaving
      ? "bg-semantic-warning"
      : isDirty
        ? "bg-semantic-warning"
        : "bg-semantic-success";

  if (!canvasVisible) return null;

  return (
    <div className="h-[24px] bg-paper-cream border-t border-paper-parchment flex items-center px-4 text-[11px] text-ink-light gap-4 flex-shrink-0">
      {/* A failed save is the one state in this row the user has to act on, so the label carries the tone
          rather than leaving it to a 6px dot. */}
      <span
        className={`flex items-center gap-1.5${saveError ? " text-semantic-error font-medium" : ""}`}
        data-testid="status-bar-canvas-save"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
        {saveStatus}
      </span>
      {saveError ? (
        <button
          type="button"
          onClick={() => void saveCanvas()}
          disabled={isSaving}
          data-testid="status-bar-save-retry"
          className="text-semantic-error underline underline-offset-2 hover:no-underline disabled:opacity-50"
        >
          Retry
        </button>
      ) : null}
      <span data-testid="status-bar-block-count">
        {/* Sprint 25.2 (P3-B) — pluralize: "1 block" vs "N blocks". */}
        {blockCount} block{blockCount === 1 ? "" : "s"}
      </span>
    </div>
  );
}
