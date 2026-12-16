"use client";

/**
 * Sprint 37 — Canvas mini-map (collapsed-by-default).
 *
 * Sprint 38 refactor — split the component into three pieces so the
 * toggle can sit inline in the canvas-area zoom-controls pill (before
 * the Minus button) while the MiniMap frame stays mounted inside
 * `<ReactFlow>` (it needs React Flow context to read the live viewport).
 *
 *   - useMinimapToggle()   — state + localStorage + Escape handler
 *   - CanvasMinimapFrame   — renders the Panel + MiniMap when `open`,
 *                            mount this INSIDE <ReactFlow>
 *   - CanvasMinimapToggle  — the map-icon button, mount it next to the
 *                            other zoom controls (chrome layer, outside
 *                            <ReactFlow>)
 *
 * Pre-Sprint-38 the toggle was a floating button at bottom-right
 * separate from the zoom pill — visually orphaned. Joshua: "the map
 * button is hidden and floating. Add it to the bar with minus plus
 * and other icons, before minus."
 *
 * The open/closed flag persists across reloads under
 * `blitz:canvas-minimap-open-v1`.
 *
 * Design notes:
 *   - Muted color register (paper-cream/80 toggle, #a0a0a0 nodes,
 *     0.05 alpha mask) so the chrome doesn't compete with canvas
 *     artifacts; it's a peripheral wayfinding aid, not a focus.
 *   - Escape collapses when open; click-outside does NOT close
 *     (mini-map is a sticky inspector, not a popover).
 */

import { useCallback, useEffect, useState } from "react";
import { MiniMap, Panel } from "@xyflow/react";
import { Map as MapIcon } from "lucide-react";

const STORAGE_KEY = "blitz:canvas-minimap-open-v1";

function loadOpen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, open ? "1" : "0");
  } catch {
    /* best-effort */
  }
}

/**
 * Shared state hook for the split toggle + frame. Call once in the
 * canvas-area parent and pass `open` / `toggle` down to both
 * `CanvasMinimapToggle` and `CanvasMinimapFrame` so they stay in sync
 * without dragging in Context or a Zustand slice for one boolean.
 *
 * Owns:
 *   - localStorage hydration on mount (SSR-safe initializer = false)
 *   - persistence on every toggle
 *   - Escape-to-close while open (skipped when an input/textarea/
 *     contenteditable has focus so a canvas-block textarea keeps its
 *     own Escape handler)
 */
export function useMinimapToggle(): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState<boolean>(false);

  // Hydrate from localStorage on mount. Done in an effect (rather than
  // useState's initializer) so SSR + first-paint match — server has no
  // window, so the initial state is always `false`, and the effect
  // upgrades on the client after hydration.
  useEffect(() => {
    setOpen(loadOpen());
  }, []);

  const toggle = useCallback(() => {
    setOpen((o) => {
      const next = !o;
      persistOpen(next);
      return next;
    });
  }, []);

  // Escape collapses while open. Skipped in editable surfaces so a
  // canvas-block textarea / input doesn't lose its own Escape handler
  // to ours.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      setOpen(false);
      persistOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return { open, toggle };
}

/**
 * The mini-map view itself — mount INSIDE `<ReactFlow>` so the MiniMap
 * component can read the live viewport from React Flow context. Hidden
 * (returns null) when `open` is false.
 *
 * Anchored bottom-right with a 48px bottom offset so it floats above
 * the zoom-controls pill (`bottom-4` outside the ReactFlow container).
 */
export function CanvasMinimapFrame({ open }: { open: boolean }) {
  if (!open) return null;
  return (
    <Panel
      position="bottom-right"
      data-testid="canvas-minimap-panel"
      // 48px bottom offset clears the zoom-controls pill that sits at
      // `bottom-4` (16px) + ~28px control height = ~44px reserved space.
      // 16px right offset matches the zoom pill's right inset
      // (right-4 = 16px) so the frame's right edge aligns with the
      // pill's right edge — visual lockup.
      style={{
        bottom: 48,
        right: 16,
        margin: 0,
      }}
    >
      <div
        className="overflow-hidden rounded-md border border-paper-parchment bg-paper-cream/80 shadow-sm"
        style={{ width: 200, height: 150 }}
        data-testid="canvas-minimap-frame"
      >
        <MiniMap
          data-testid="canvas-minimap"
          nodeColor="#a0a0a0"
          nodeStrokeColor="#a0a0a0"
          maskColor="rgba(0,0,0,0.05)"
          pannable
          zoomable
          // Strip MiniMap's own Panel chrome — the wrapper above owns
          // the border + radius. `position: relative` defuses React
          // Flow's default `position: absolute` so the mini-map flows
          // inside the wrapper instead of pinning itself to the
          // ReactFlow root.
          style={{
            width: 200,
            height: 150,
            background: "transparent",
            position: "relative",
            bottom: "auto",
            right: "auto",
            margin: 0,
          }}
          ariaLabel="Canvas mini-map"
        />
      </div>
    </Panel>
  );
}

/**
 * The toggle button — mount in the canvas-area zoom-controls pill,
 * outside `<ReactFlow>`. Styled to match the sibling Minus / Plus /
 * RotateCcw / Maximize2 buttons (w-7 h-7, rounded-sm, hover paper-sand)
 * so it reads as part of the same pill.
 */
export function CanvasMinimapToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      data-testid="canvas-minimap-toggle"
      aria-pressed={open}
      aria-label={open ? "Hide mini-map" : "Show mini-map"}
      title={open ? "Hide mini-map" : "Show mini-map"}
      className={`w-7 h-7 flex items-center justify-center rounded-sm transition-all duration-fast ${
        open
          ? "bg-paper-sand text-ink-dark"
          : "text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
      }`}
    >
      <MapIcon size={14} />
    </button>
  );
}

/**
 * Backwards-compatible single-component form used by the unit test —
 * wires the hook to both pieces and renders them together. Production
 * code uses the split form (`useMinimapToggle` + the two components
 * mounted in their respective layers).
 */
export function CanvasMinimap() {
  const { open, toggle } = useMinimapToggle();
  return (
    <>
      <CanvasMinimapFrame open={open} />
      <CanvasMinimapToggle open={open} onToggle={toggle} />
    </>
  );
}
