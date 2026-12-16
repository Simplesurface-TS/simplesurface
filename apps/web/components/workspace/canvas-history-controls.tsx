"use client";

/**
 * Sprint 36A → Sprint 38.2 — canvas history controls (Undo / Redo).
 *
 * Pre-36A the buttons sat in the global AppHeader's right rail
 * (Search · Undo · Redo · Theme · User). Undo/redo state is canvas-
 * scoped only — `useCanvasHistory()` operates on `useCanvasStore`,
 * snapshotting blocks + connections — so the trigger belongs ON the
 * canvas, not in global chrome.
 *
 * Sprint 36A landed them as their own pill at `bottom-14 right-4` (one
 * row up from the zoom pill). When the mini-map opened (Sprint 37) and
 * the minimap toggle moved into the zoom pill (Sprint 38), the 200×150
 * mini-map frame at `bottom: 48 right: 16` started rendering *over* the
 * undo/redo pill at `bottom: 56` — Joshua's "weirdly designed" report.
 *
 * Sprint 38.2 fix: stop carrying a second pill. This component now
 * returns ONLY the two buttons + a thin separator; canvas-area slots
 * them into the LEFT end of the unified zoom-controls pill, ahead of
 * the mini-map toggle. Result: one pill at the bottom-right, no
 * stacking, no mini-map collision.
 *
 * Keyboard shortcuts (Ctrl+Z / Ctrl+Shift+Z) remain wired in the
 * workspace page — this component is purely the click affordance.
 */

import { Undo2, Redo2 } from "lucide-react";
import { useCanvasHistory } from "@/lib/use-canvas-history";

export function CanvasHistoryControls() {
  const { undo, redo, canUndo, canRedo } = useCanvasHistory();

  return (
    <>
      <button
        type="button"
        onClick={undo}
        disabled={!canUndo}
        className="w-7 h-7 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
        aria-label="Undo"
        title="Undo (Ctrl+Z)"
        data-testid="canvas-history-undo"
      >
        <Undo2 size={14} />
      </button>
      <button
        type="button"
        onClick={redo}
        disabled={!canRedo}
        className="w-7 h-7 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
        aria-label="Redo"
        title="Redo (Ctrl+Y)"
        data-testid="canvas-history-redo"
      >
        <Redo2 size={14} />
      </button>
      {/* Thin separator between history-group (Undo/Redo) and
          view-group (Minimap/Zoom/Fit). 1px wide vertical bar; uses
          the same parchment hue as the pill border. */}
      <span
        aria-hidden
        className="mx-1 inline-block w-px self-stretch bg-paper-parchment"
        data-testid="canvas-controls-separator"
      />
    </>
  );
}
