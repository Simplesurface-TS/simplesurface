/**
 * Sprint 17.8 #8 — canvas fit-to-view helpers.
 *
 * Extracted so both the toolbar's Reset (snap-fit) and Fit
 * (animated) buttons share the same options + bounds math, and so
 * future callers (fit-to-selection, focus-on-skill-result) can
 * piggyback on the same helper rather than re-deriving padding /
 * zoom clamps inline.
 *
 * The bounds calculation is independent of ReactFlow — it's a pure
 * function over CanvasBlock[] — so it can drive non-ReactFlow
 * callers too (e.g. snapshot exports, mini-map sync, "frame this
 * block" popovers in future passes).
 */

import type { CanvasBlock } from "@simplesurface/shared";

/**
 * The lowest zoom the canvas itself allows. Fit-all controls must
 * be allowed to reach this floor; otherwise a wide/spread-out canvas
 * can need 25-49% zoom while "Fit" refuses to go below 50%.
 */
export const FIT_ALL_MIN_ZOOM = 0.25;

/** Default fit options used by the toolbar buttons. */
export const FIT_OPTIONS_ANIMATED = {
  padding: 0.15,
  duration: 300,
  minZoom: FIT_ALL_MIN_ZOOM,
  maxZoom: 1,
} as const;

/** Snap-fit (no animation) — used by Reset for instant "show me everything". */
export const FIT_OPTIONS_SNAP = {
  padding: 0.15,
  duration: 0,
  minZoom: FIT_ALL_MIN_ZOOM,
  maxZoom: 1,
} as const;

/**
 * Shared guard for "fit all content" actions. ReactFlow fitView()
 * is undefined UX on an empty canvas, so every visible entry point
 * should either disable itself or fall back to a different reset.
 */
export function canFitContent(blockCount: number): boolean {
  return blockCount > 0;
}

/**
 * Compute the bounding box of a set of canvas blocks. Returns
 * `null` when the input is empty so callers can early-out (fitView
 * with no nodes is a noop in ReactFlow but explicit null here lets
 * callers fall back to a different default behavior).
 */
export function frameToBounds(blocks: CanvasBlock[]): {
  x: number;
  y: number;
  width: number;
  height: number;
} | null {
  if (blocks.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of blocks) {
    const w = b.width || 200;
    const h = b.height || 100;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + w > maxX) maxX = b.x + w;
    if (b.y + h > maxY) maxY = b.y + h;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * canvas-focus-zoom — fit-options used by the focusBlock effect in
 * canvas-area.tsx. Replaces the pre-zoom setCenter call (which only
 * panned, preserving current zoom) with a real fit-to-block zoom.
 *
 * `maxZoom: 1.5` keeps tiny blocks (skill-refusal cards, charts) from
 * blowing up to 4x. `minZoom: 0.5` keeps very large blocks from
 * yanking the user out to a useless overview. `padding: 0.2` leaves
 * ~20% breathing room around the focused block.
 */
export const FOCUS_BLOCK_OPTIONS = {
  padding: 0.2,
  duration: 300,
  minZoom: 0.5,
  maxZoom: 1.5,
} as const;

/**
 * canvas-focus-zoom — compute the fit-bounds rectangle for a single
 * block. Falls back to 320x200 when a block has a falsy width /
 * height (0 or missing). CanvasBlock.width / height are typed as
 * required `number` on the shared shape but persisted rows have
 * historically carried 0 / undefined for freshly-spawned blocks
 * before the resize observer has run — matches the `b.width || 200`
 * defensive pattern in frameToBounds above.
 */
export function blockToFocusBounds(block: {
  x: number;
  y: number;
  width?: number | undefined;
  height?: number | undefined;
}): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  return {
    x: block.x,
    y: block.y,
    width: block.width || 320,
    height: block.height || 200,
  };
}

/**
 * canvas-focus-zoom — react-flow's fitBounds signature (the subset
 * the focus effect needs). Inlined here so the focusBlock effect /
 * its tests don't need to import the runtime type from @xyflow/react
 * just to spy on the call.
 */
export type FitBoundsFn = (
  bounds: { x: number; y: number; width: number; height: number },
  options: { padding: number; duration: number; minZoom: number; maxZoom: number }
) => void;

/**
 * canvas-focus-zoom — pure side-effect helper shared between the
 * canvas-area focusBlock effect and its tests. Calls fitBounds with
 * the focus-zoom contract when the block exists, then consumes the
 * pending-focus flag either way. If the block was deleted between
 * the focus-request and the effect firing, we still clear the
 * flag — keeps the canvas store from getting stuck in "pending"
 * with no pending block to focus.
 */
export function applyFocusBlock(
  block:
    | { x: number; y: number; width?: number | undefined; height?: number | undefined }
    | undefined,
  fitBounds: FitBoundsFn,
  consumeFocusBlock: () => void
): void {
  if (block) {
    fitBounds(blockToFocusBounds(block), FOCUS_BLOCK_OPTIONS);
  }
  consumeFocusBlock();
}
