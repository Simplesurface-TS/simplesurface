"use client";

import { useCallback, useRef } from "react";

/**
 * Reusable drag handle for resizing a flex/fixed-size container.
 *
 * Why a dedicated component:
 *   - Pointer-capture + clamp + live-vs-commit callbacks are the
 *     same pattern any resizable splitter needs. Codifying here
 *     means Pass 17 (doc panel) and any future resizable surface
 *     (properties panel, etc.) share one implementation — no
 *     drift in how the handle feels under the cursor.
 *   - Keeps the math out of consuming components. Parent passes
 *     `getInitialWidth()` + min/max; the handle does the rest.
 *
 * How it works:
 *   1. On pointerdown, we snapshot the current container size
 *      (via getInitialWidth — name kept for backwards-compat;
 *      represents height for vertical handles) and capture the
 *      pointer.
 *   2. On pointermove, we compute `newSize = startSize ± delta`
 *      (sign + axis depend on `direction`) and clamp to [min, max].
 *      The clamped value fires `onResize` — parent reacts by
 *      repainting.
 *   3. On pointerup, we fire `onResizeEnd(finalSize)` so parent
 *      can commit to persistent store. Only then does the saved
 *      state change — intermediate drag frames don't thrash
 *      localStorage.
 *
 * Parent pattern:
 *   const [dragSize, setDragSize] = useState<number | null>(null);
 *   const effective = dragSize ?? storeSize;
 *   <ResizeHandle
 *     direction="left" | "right" | "top" | "bottom"
 *     getInitialWidth={() => ref.current!.getBoundingClientRect().width}
 *     onResize={setDragSize}
 *     onResizeEnd={(w) => { setDragSize(null); store.set(w); }}
 *   />
 *
 * 2026-05-15 — vertical mode added. The handle accepts "top" /
 * "bottom" directions in addition to "left" / "right"; vertical
 * mode operates on container HEIGHT (the `getInitialWidth` callback
 * should return the bounding-box height in that case — the prop
 * name is retained for backwards-compatibility with the four
 * existing horizontal call sites). First consumer is the Moe
 * prompt textarea, where the analyst drags the top edge to grow
 * the input area upward while it stays anchored to the bottom of
 * the panel.
 *
 * Accessibility: renders role="separator" with aria-orientation
 * matching the axis (horizontal handles report "vertical" — the
 * separator is a vertical line — and vice versa).
 * Keyboard resize (←/→/↑/↓) is intentionally out of scope —
 * mouse is 99% of use cases and a11y keyboard resize is a
 * dedicated UX problem (step size? hold behavior?) best solved
 * with a proper pattern library next to other a11y work.
 */
export type ResizeDirection = "left" | "right" | "top" | "bottom";

function isHorizontal(direction: ResizeDirection): boolean {
  return direction === "left" || direction === "right";
}

export interface ResizeHandleProps {
  /**
   * Called on pointerdown to snapshot the current size in px.
   *
   * For horizontal handles (direction "left"/"right") this is the
   * container width; for vertical handles ("top"/"bottom") it's the
   * container height. The prop name is retained as `getInitialWidth`
   * to avoid churning the four existing horizontal call sites —
   * treat it as "getInitialSize" in vertical mode.
   */
  getInitialWidth: () => number;
  /** Lower bound for the resulting size in px. */
  minWidth: number;
  /** Upper bound for the resulting size in px. */
  maxWidth: number;
  /**
   * Edge the handle sits on relative to the resizable container.
   *
   *   - "left"   horizontal handle on the container's left edge;
   *              dragging further LEFT increases width (doc panel,
   *              anchored to the row's right edge).
   *   - "right"  horizontal handle on the right edge; dragging
   *              RIGHT increases width (Moe panel + sidebar,
   *              anchored to the row's left edge).
   *   - "top"    2026-05-15: vertical handle on the top edge;
   *              dragging UP increases height (Moe prompt textarea,
   *              anchored to the bottom of its container, growing
   *              upward).
   *   - "bottom" vertical handle on the bottom edge; dragging
   *              DOWN increases height (symmetric for future use).
   */
  direction?: ResizeDirection;
  /** Fires continuously during the drag for live visual feedback. */
  onResize: (size: number) => void;
  /** Fires once on pointerup with the final committed size. */
  onResizeEnd?: (size: number) => void;
  /** Custom aria-label. Default: "Resize panel". Override when
   *  multiple resize handles coexist on one page. */
  "aria-label"?: string;
  className?: string;
}

export function ResizeHandle({
  getInitialWidth,
  minWidth,
  maxWidth,
  direction = "left",
  onResize,
  onResizeEnd,
  "aria-label": ariaLabel = "Resize panel",
  className,
}: ResizeHandleProps) {
  const dragRef = useRef<{
    startClientX: number;
    startClientY: number;
    startSize: number;
    last: number;
  } | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      dragRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startSize: getInitialWidth(),
        last: getInitialWidth(),
      };
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      e.preventDefault();
    },
    [getInitialWidth]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      // Pick the axis + sign by direction:
      //   "left"   → dragging LEFT (negative deltaX) grows width
      //   "right"  → dragging RIGHT (positive deltaX) grows width
      //   "top"    → dragging UP (negative deltaY) grows height
      //   "bottom" → dragging DOWN (positive deltaY) grows height
      const deltaX = e.clientX - dragRef.current.startClientX;
      const deltaY = e.clientY - dragRef.current.startClientY;
      let raw: number;
      if (direction === "left") raw = dragRef.current.startSize - deltaX;
      else if (direction === "right") raw = dragRef.current.startSize + deltaX;
      else if (direction === "top") raw = dragRef.current.startSize - deltaY;
      else raw = dragRef.current.startSize + deltaY; // "bottom"
      const clamped = Math.max(minWidth, Math.min(maxWidth, raw));
      dragRef.current.last = clamped;
      onResize(clamped);
    },
    [direction, minWidth, maxWidth, onResize]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      const final = dragRef.current.last;
      dragRef.current = null;
      onResizeEnd?.(final);
    },
    [onResizeEnd]
  );

  const horizontal = isHorizontal(direction);

  // Outer hit area: horizontal handles are a 1.5w vertical stripe
  // spanning the container's full height (with col-resize cursor);
  // vertical handles are a 1.5h horizontal stripe spanning the
  // container's full width (row-resize cursor). The -3px offset
  // straddles the visible edge so the analyst doesn't have to land
  // pixel-perfect on the line.
  const outerClasses = horizontal
    ? [
        "absolute top-0 bottom-0 w-1.5 cursor-col-resize",
        direction === "left" ? "-left-[3px]" : "-right-[3px]",
      ].join(" ")
    : [
        "absolute left-0 right-0 h-1.5 cursor-row-resize",
        direction === "top" ? "-top-[3px]" : "-bottom-[3px]",
      ].join(" ");

  // 1px guide: a thin parchment line centered on the visible edge.
  // Vertical stripe for horizontal handles, horizontal stripe for
  // vertical ones. Sits at opacity-40 at rest so analysts can see
  // "this is draggable" without the chrome competing with
  // surrounding content; crisps to full opacity on hover/active.
  const guideClasses = horizontal
    ? [
        "absolute top-0 bottom-0 w-px",
        direction === "left" ? "left-1/2 -translate-x-1/2" : "right-1/2 translate-x-1/2",
      ].join(" ")
    : [
        "absolute left-0 right-0 h-px",
        direction === "top" ? "top-1/2 -translate-y-1/2" : "bottom-1/2 translate-y-1/2",
      ].join(" ");

  return (
    <div
      role="separator"
      // ARIA: a separator's orientation describes the line it draws,
      // not the axis of motion. A handle on a left/right edge draws
      // a vertical line; on a top/bottom edge it draws a horizontal
      // line. (This mirrors what assistive tech reads back to the
      // user — "horizontal separator" for a top/bottom drag.)
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      className={
        outerClasses +
        " touch-none group z-20 " +
        "hover:bg-accent-amber/20 active:bg-accent-amber/40 transition-colors duration-fast " +
        (className ?? "")
      }
    >
      <div
        aria-hidden
        className={
          guideClasses +
          " bg-paper-parchment opacity-40 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-fast"
        }
      />
    </div>
  );
}
