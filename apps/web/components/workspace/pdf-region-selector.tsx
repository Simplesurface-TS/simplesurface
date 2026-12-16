"use client";

/**
 * Sprint 15.5 — production PDF region selector with tri-modal UX.
 *
 * Replaces the dead Sprint 15.X.12 v1 (setPointerCapture) and v2
 * (document-level mouse listeners) implementations that both
 * failed for real users in real Chrome under React 19.
 *
 * Sprint 15.5 Phase 2 step 0 diagnostic confirmed:
 *  - v2's mechanism was attaching `mousemove` + `mouseup` on
 *    document at pointerdown time. When the event source dispatched
 *    only pointer events (CDP synthetic; possibly preventDefault
 *    cascading; possibly scroll-pan default), the gesture was
 *    silently dropped because v2's finalize logic only fired on
 *    `mouseup`.
 *  - This v3 architecture: pointer events end-to-end. Document
 *    listens for pointermove + pointerup + pointercancel.
 *    setPointerCapture on the overlay for page-boundary survival.
 *    Doesn't depend on the legacy mouse compatibility cascade.
 *
 * Mode-aware behavior (Sprint 15.5 §2.b — Joshua's spec):
 *  - mode='cursor-text': overlay should NOT be mounted at all.
 *    Native browser text selection works through the text layer.
 *    PdfSelectionToolbar handles the post-selection UX.
 *  - mode='box-text': drag a rectangle. On release, compute spans
 *    intersecting the bbox + build a Range + call
 *    `window.getSelection().addRange(range)`. The browser renders
 *    a NATIVE text selection (blue highlight) and the existing
 *    PdfSelectionToolbar fires automatically. No new preview UI.
 *  - mode='snapshot': drag a rectangle. On release, rasterize the
 *    canvas region under the bbox + emit `onSnapshot(blob, ...)`.
 *    Parent shows a small "Send to canvas / Cancel" preview.
 *
 * The parent (`PdfViewer`) decides whether to mount this component
 * at all (only when mode != 'cursor-text') AND passes the mode in.
 *
 * Permanent structured logging via `console.warn("[pdf-region]
 * ...")` per Sprint 15.5 hard rule #11. Removed in production
 * builds via the standard log-stripping; kept verbose in dev.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  rasterizeCanvasRegion,
  selectSpansInRect,
  type ClientRect,
} from "@/lib/pdf-region-extract";

const LOG = "[pdf-region]";
const MIN_DRAG_PX = 5;

export type PdfBoxSelectMode = "box-text" | "snapshot";

export interface PdfRegionSelectorProps {
  pageNumber: number;
  pageScale: number;
  /** Ref to the rendered <canvas> element pdfjs draws into. Used
   * for getBoundingClientRect (cursor → CSS px) and (snapshot
   * mode) for `getImageData` extraction. */
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  /** Ref to the page-wrapper that contains both the canvas and
   * the text-layer. Used (box-text mode) to query the text-layer
   * via `.react-pdf__Page__textContent`. */
  wrapperRef: React.RefObject<HTMLElement | null>;
  /** Active mode. Parent unmounts this component entirely when
   * mode is 'cursor-text'. */
  mode: PdfBoxSelectMode;
  /** Display name of the source PDF (e.g. "acme-10k.pdf"). Used
   * in caption attribution on snapshot blocks. */
  fileName: string;
  /** Snapshot mode — fired on pointerup with the rasterized region. */
  onSnapshot: (input: {
    blob: Blob;
    widthPx: number;
    heightPx: number;
    pageNumber: number;
    bboxCss: { x: number; y: number; w: number; h: number };
    /** Already-formatted caption: "Page N · fileName". */
    caption: string;
  }) => void;
  /** Box-text mode — fired on pointerup with the resulting selection
   * info (mostly for telemetry; the actual selection is already
   * installed on `window.getSelection()` at this point). */
  onBoxTextSelected?: (input: { spanCount: number; pageNumber: number }) => void;
}

interface DragState {
  startCssX: number;
  startCssY: number;
  currentCssX: number;
  currentCssY: number;
  pointerId: number;
}

export function PdfRegionSelector({
  pageNumber,
  pageScale: _pageScale, // reserved for future PDF-point provenance; not used in this component yet
  canvasRef,
  wrapperRef,
  mode,
  fileName,
  onSnapshot,
  onBoxTextSelected,
}: PdfRegionSelectorProps) {
  const dragRef = useRef<DragState | null>(null);
  const [visualRect, setVisualRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  // Refs for callbacks so document-level listeners stay current
  // through parent re-renders without re-attaching.
  const onSnapshotRef = useRef(onSnapshot);
  const onBoxTextSelectedRef = useRef(onBoxTextSelected);
  const modeRef = useRef(mode);
  const fileNameRef = useRef(fileName);
  useEffect(() => {
    onSnapshotRef.current = onSnapshot;
    onBoxTextSelectedRef.current = onBoxTextSelected;
    modeRef.current = mode;
    fileNameRef.current = fileName;
  }, [onSnapshot, onBoxTextSelected, mode, fileName]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Primary mouse button only.
      if (e.button !== 0) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();

      const cssX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const cssY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

      dragRef.current = {
        startCssX: cssX,
        startCssY: cssY,
        currentCssX: cssX,
        currentCssY: cssY,
        pointerId: e.pointerId,
      };
      setVisualRect({ left: cssX, top: cssY, width: 0, height: 0 });

      // Pointer capture on the overlay — handles page-boundary
      // crossing (cursor leaves the overlay, capture keeps events
      // flowing back to it). Per Sprint 15.5 plan §2.a + verified
      // in step-0 diagnostic.
      const overlay = e.currentTarget;
      try {
        overlay.setPointerCapture(e.pointerId);
      } catch {
        /* setPointerCapture unsupported; document listeners below
           still work via bubble. */
      }

      const handlePointerMove = (ev: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag || ev.pointerId !== drag.pointerId) return;
        const c = canvasRef.current;
        if (!c) return;
        const r = c.getBoundingClientRect();
        const cx = Math.max(0, Math.min(r.width, ev.clientX - r.left));
        const cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
        drag.currentCssX = cx;
        drag.currentCssY = cy;
        setVisualRect({
          left: Math.min(drag.startCssX, cx),
          top: Math.min(drag.startCssY, cy),
          width: Math.abs(cx - drag.startCssX),
          height: Math.abs(cy - drag.startCssY),
        });
      };

      const handlePointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== dragRef.current?.pointerId) return;
        console.warn(`${LOG} pointercancel — drag aborted`, {
          page: pageNumber,
          mode: modeRef.current,
        });
        cleanup();
        dragRef.current = null;
        setVisualRect(null);
      };

      const handlePointerUp = (ev: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag || ev.pointerId !== drag.pointerId) return;
        cleanup();
        dragRef.current = null;
        setVisualRect(null);

        const cssX0 = Math.min(drag.startCssX, drag.currentCssX);
        const cssY0 = Math.min(drag.startCssY, drag.currentCssY);
        const cssX1 = Math.max(drag.startCssX, drag.currentCssX);
        const cssY1 = Math.max(drag.startCssY, drag.currentCssY);
        const width = cssX1 - cssX0;
        const height = cssY1 - cssY0;

        // Click-or-tiny-drag: ignore.
        if (width < MIN_DRAG_PX || height < MIN_DRAG_PX) {
          console.warn(`${LOG} drag below 5px floor; ignoring`, {
            page: pageNumber,
            mode: modeRef.current,
            width,
            height,
          });
          return;
        }

        const bboxCss = { x: cssX0, y: cssY0, w: width, h: height };

        // Mode dispatch.
        const currentMode = modeRef.current;
        if (currentMode === "box-text") {
          finalizeBoxText(bboxCss, ev);
        } else if (currentMode === "snapshot") {
          void finalizeSnapshot(bboxCss);
        }
      };

      const cleanup = () => {
        document.removeEventListener("pointermove", handlePointerMove);
        document.removeEventListener("pointerup", handlePointerUp);
        document.removeEventListener("pointercancel", handlePointerCancel);
      };

      document.addEventListener("pointermove", handlePointerMove);
      document.addEventListener("pointerup", handlePointerUp);
      document.addEventListener("pointercancel", handlePointerCancel);

      console.warn(`${LOG} pointerdown — drag started`, {
        page: pageNumber,
        mode: modeRef.current,
        cssX,
        cssY,
      });
    },
    // finalizeBoxText + finalizeSnapshot intentionally read refs
    // (modeRef, onSnapshotRef, etc.) so they don't need to be in
    // the dep array; including them would re-attach the pointer
    // listener on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvasRef, pageNumber]
  );

  /* ── Mode finalizers ────────────────────────────────────── */

  const finalizeBoxText = (
    bboxCss: { x: number; y: number; w: number; h: number },
    _ev: PointerEvent
  ) => {
    // Locate the text-layer for this page. react-pdf renders it as
    // `.react-pdf__Page__textContent` inside the page wrapper.
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      console.warn(`${LOG} box-text: wrapper missing`, { page: pageNumber });
      return;
    }
    const textLayer = wrapper.querySelector(".react-pdf__Page__textContent") as HTMLElement | null;
    if (!textLayer) {
      console.warn(`${LOG} box-text: text-layer not yet rendered`, { page: pageNumber });
      return;
    }

    // Convert canvas-relative bbox to viewport-relative for span
    // intersection (each span's getBoundingClientRect is viewport-
    // relative).
    const c = canvasRef.current;
    if (!c) return;
    const cRect = c.getBoundingClientRect();
    const viewportBbox: ClientRect = {
      left: cRect.left + bboxCss.x,
      top: cRect.top + bboxCss.y,
      right: cRect.left + bboxCss.x + bboxCss.w,
      bottom: cRect.top + bboxCss.y + bboxCss.h,
    };

    const result = selectSpansInRect(textLayer, viewportBbox);
    console.warn(`${LOG} box-text: spans selected`, {
      page: pageNumber,
      spanCount: result.spanCount,
      preview: result.rangeText.slice(0, 80),
    });
    onBoxTextSelectedRef.current?.({
      spanCount: result.spanCount,
      pageNumber,
    });
  };

  const finalizeSnapshot = async (bboxCss: { x: number; y: number; w: number; h: number }) => {
    const c = canvasRef.current;
    if (!c) return;
    try {
      const result = await rasterizeCanvasRegion(c, bboxCss);
      const caption = `Page ${pageNumber} · ${fileNameRef.current}`;
      console.warn(`${LOG} snapshot: rasterized`, {
        page: pageNumber,
        widthPx: result.widthPx,
        heightPx: result.heightPx,
        bytes: result.blob.size,
      });
      onSnapshotRef.current({
        blob: result.blob,
        widthPx: result.widthPx,
        heightPx: result.heightPx,
        pageNumber,
        bboxCss,
        caption,
      });
    } catch (err) {
      console.warn(`${LOG} snapshot: rasterize failed`, {
        page: pageNumber,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Visual style for the in-flight drag rectangle. Box-text mode
  // gets a translucent blue (matches native selection); snapshot
  // gets amber (distinct affordance for "this is an image cut").
  const rectColorStyle =
    mode === "snapshot"
      ? "border-accent-amber bg-accent-amber/15"
      : "border-blue-400 bg-blue-400/10";

  return (
    <div
      data-testid={`pdf-region-selector-${mode}-page-${pageNumber}`}
      role="presentation"
      style={{ touchAction: "none", userSelect: "none" }}
      className="absolute inset-0 z-20 cursor-crosshair"
      onPointerDown={handlePointerDown}
      // Suppress text-selection during box drag. Box-text mode
      // SETS a selection programmatically AFTER the drag; we don't
      // want the browser's incidental drag-to-select racing it.
      onMouseDown={(e) => e.preventDefault()}
    >
      {visualRect && (
        <div
          data-testid={`pdf-region-preview-rect-${mode}`}
          className={`absolute pointer-events-none border-2 ${rectColorStyle}`}
          style={visualRect}
        />
      )}
    </div>
  );
}
