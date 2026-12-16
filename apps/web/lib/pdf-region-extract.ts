/**
 * Sprint 15.5 — pure helpers for the box-text + snapshot modes
 * of the PDF region selector.
 *
 * Two operations, both client-side:
 *
 *   1. `selectSpansInRect` — find every text-layer `<span>` whose
 *      bounding rect intersects a user-drawn bbox, then build a
 *      browser-native `Range` covering them, then call
 *      `window.getSelection().addRange(range)`. The result: the
 *      browser renders a native text selection (blue highlight)
 *      and the existing `PdfSelectionToolbar` (which listens for
 *      `selectionchange`) lights up automatically. From the user's
 *      POV, drawing a box is identical to cursor-drag selection.
 *
 *   2. `rasterizeCanvasRegion` — extract a rectangular region from
 *      the rendered pdfjs canvas as a PNG Blob. Uses
 *      `getImageData` + a fresh canvas + `toBlob`. No backend
 *      round-trip. Used by snapshot mode.
 *
 * Both helpers are intentionally framework-agnostic + side-effect-
 * minimal: they DO mutate `window.getSelection()` (selectSpansInRect)
 * and DO create transient blob URLs (rasterizeCanvasRegion), but
 * they don't touch React state or any store. Callers wire them
 * into the appropriate UX paths.
 *
 * Sprint 15.5 plan §2.d / §2.e.
 */

/** Rect in CSS pixels, viewport-relative (matches getBoundingClientRect). */
export interface ClientRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/* ─── Box-text mode (Mode 2) ──────────────────────────────────── */

/**
 * Find every span in the given text-layer element whose bounding
 * rect intersects `bbox` (viewport-relative CSS pixels), then for
 * each intersecting span build a CHARACTER-LEVEL sub-range
 * containing only the characters whose own rects fall in the
 * bbox, then install all of those sub-ranges into the window's
 * Selection. Modern Chrome supports multi-range Selections.
 *
 * Returns the total number of characters selected + the resulting
 * `Selection.toString()`.
 *
 * Algorithm:
 *  - querySelectorAll('span') on the text-layer.
 *  - For each span whose own rect intersects bbox:
 *    - Walk its text node character by character.
 *    - For each char, build a 1-char Range, read its rect.
 *    - Find the contiguous run of in-bbox characters
 *      (handles multi-line spans naturally — char rects encode
 *      line wrap).
 *    - If found, build a sub-range and `addRange` it to the
 *      Selection.
 *  - First span's first sub-range is added LAST? No — we add in
 *    document order so Selection.toString() preserves reading
 *    order.
 *
 * Multi-range support note: Chrome supports multi-range
 * Selections per W3C spec since ~v33. `addRange` after the first
 * is respected. Some edge cases exist (Selection.toString may
 * concatenate without separators between ranges); we accept this.
 *
 * Caller responsibility: ensure the text-layer is fully rendered
 * BEFORE calling. PdfRegionSelector waits for `onRenderSuccess`
 * and additionally for the text-layer DOM via querySelector.
 */
export function selectSpansInRect(
  textLayerEl: HTMLElement,
  bbox: ClientRect
): { spanCount: number; rangeText: string } {
  const allSpans = Array.from(textLayerEl.querySelectorAll("span")) as HTMLSpanElement[];
  const intersectingSpans = allSpans.filter((span) => {
    const r = span.getBoundingClientRect();
    return r.right > bbox.left && r.left < bbox.right && r.bottom > bbox.top && r.top < bbox.bottom;
  });

  const sel = window.getSelection();
  // Defensive: always start from a clean Selection so a previous
  // box-text leftover doesn't pollute.
  sel?.removeAllRanges();

  if (intersectingSpans.length === 0) {
    return { spanCount: 0, rangeText: "" };
  }

  if (!sel) return { spanCount: 0, rangeText: "" };

  // Build ONE contiguous Range from the first in-bbox character
  // of the first intersecting span to the last in-bbox character
  // of the last intersecting span. Why one range, not many:
  //
  //   Chrome's Selection only RENDERS one range visually. Multiple
  //   addRange() calls succeed at the API level but only the first
  //   range gets highlighted. So multi-range selection looks like
  //   "only the first cell got selected" — exactly the bug Joshua
  //   reproduced on a table box-select 2026-04-28.
  //
  // The contiguous-range approach gives a native blue highlight
  // covering the visible block from box-start to box-end. For
  // paragraph-shaped + table-shaped boxes this matches user
  // intent. For narrow boxes spanning multiple lines (column-
  // mode), this over-selects intermediate lines — true column-
  // mode requires custom highlight overlays + a separate toolbar
  // (Sprint 15.5b polish).
  const firstSubRange = findCharSubRange(intersectingSpans[0], bbox);
  const lastSubRange = findCharSubRange(intersectingSpans[intersectingSpans.length - 1], bbox);
  if (!firstSubRange || !lastSubRange) {
    return { spanCount: 0, rangeText: "" };
  }

  const contiguous = document.createRange();
  contiguous.setStart(firstSubRange.startContainer, firstSubRange.startOffset);
  contiguous.setEnd(lastSubRange.endContainer, lastSubRange.endOffset);
  sel.addRange(contiguous);

  return { spanCount: intersectingSpans.length, rangeText: sel.toString() };
}

/**
 * For a single span, find the contiguous run of characters whose
 * own bounding rects fall within `bbox`, then return a Range
 * scoped to that character sub-run. Returns null if no character
 * is in-bbox.
 *
 * Performance: O(N) per span where N = char count. For typical
 * PDF spans (a few words to a few lines) this is sub-millisecond.
 *
 * Whitespace handling: zero-width characters are SKIPPED for
 * inclusion (their rect is empty so they never "intersect" the
 * bbox), but the resulting range may still include them if they
 * fall between two in-bbox characters. That's correct: the
 * resulting selection text contains whitespace as users expect.
 */
function findCharSubRange(span: HTMLElement, bbox: ClientRect): Range | null {
  // Find the text node inside the span. react-pdf's text-layer
  // spans wrap a single text node containing the run.
  let textNode: Text | null = null;
  for (const node of Array.from(span.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      textNode = node as Text;
      break;
    }
  }
  if (!textNode) return null;
  const text = textNode.textContent ?? "";
  if (text.length === 0) return null;

  let firstIn = -1;
  let lastIn = -1;
  const probe = document.createRange();

  for (let i = 0; i < text.length; i++) {
    probe.setStart(textNode, i);
    probe.setEnd(textNode, i + 1);
    const r = probe.getBoundingClientRect();
    // Empty rect (zero-width character; can happen for some
    // whitespace classes on certain fonts) — don't count as
    // in-bbox, but don't break the contiguous run either.
    if (r.width === 0 && r.height === 0) continue;
    const intersects =
      r.right > bbox.left && r.left < bbox.right && r.bottom > bbox.top && r.top < bbox.bottom;
    if (intersects) {
      if (firstIn === -1) firstIn = i;
      lastIn = i;
    }
  }

  if (firstIn === -1) return null;

  const subRange = document.createRange();
  subRange.setStart(textNode, firstIn);
  subRange.setEnd(textNode, lastIn + 1);
  return subRange;
}

/* ─── Snapshot mode (Mode 3) ──────────────────────────────────── */

/**
 * Extract a rectangular region from a canvas as a PNG Blob.
 * Coordinates are in CSS pixels relative to the canvas's bounding
 * rect (NOT relative to the canvas's intrinsic backing-store
 * resolution). The function reads the canvas's actual width-to-
 * CSS ratio and scales accordingly — this matters for HiDPI and
 * for cross-display drags (per Sprint 15.5 plan stress-test §9,
 * `window.devicePixelRatio` is the wrong knob; the actual ratio
 * `canvas.width / cssRect.width` is correct).
 *
 * Returns a Promise of a Blob (PNG) plus the rendered pixel
 * dimensions of the snapshot (= bbox * cssToBackingRatio).
 *
 * Throws if:
 *  - bbox is degenerate (zero area)
 *  - canvas is cross-origin tainted (shouldn't happen; pdfjs
 *    renders to same-origin)
 *  - getImageData / putImageData / toBlob fails for any reason
 */
export interface SnapshotResult {
  blob: Blob;
  /** Snapshot dimensions in canvas backing-store pixels. */
  widthPx: number;
  heightPx: number;
}

export async function rasterizeCanvasRegion(
  canvas: HTMLCanvasElement,
  /** bbox in CSS pixels, relative to canvas's bounding rect. */
  bboxCss: { x: number; y: number; w: number; h: number }
): Promise<SnapshotResult> {
  if (bboxCss.w <= 0 || bboxCss.h <= 0) {
    throw new Error("rasterizeCanvasRegion: bbox has zero area");
  }

  const cssRect = canvas.getBoundingClientRect();
  // Per Sprint 15.5 plan stress-test §9: use the canvas's ACTUAL
  // backing-store-to-CSS ratio, not window.devicePixelRatio.
  // Browser zoom + cross-display drags can make these differ.
  const xRatio = canvas.width / cssRect.width;
  const yRatio = canvas.height / cssRect.height;

  const sx = Math.round(bboxCss.x * xRatio);
  const sy = Math.round(bboxCss.y * yRatio);
  const sw = Math.max(1, Math.round(bboxCss.w * xRatio));
  const sh = Math.max(1, Math.round(bboxCss.h * yRatio));

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("rasterizeCanvasRegion: 2d context unavailable");
  }

  // Read the source pixels.
  const imageData = ctx.getImageData(sx, sy, sw, sh);

  // Render onto a fresh canvas at the same backing-store
  // resolution. Then toBlob().
  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const outCtx = out.getContext("2d");
  if (!outCtx) {
    throw new Error("rasterizeCanvasRegion: output 2d context unavailable");
  }
  outCtx.putImageData(imageData, 0, 0);

  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) {
    throw new Error("rasterizeCanvasRegion: toBlob returned null");
  }

  return { blob, widthPx: sw, heightPx: sh };
}

/* ─── Coordinate-space conversions ────────────────────────────── */

/**
 * Convert a bbox from CSS pixels (canvas-relative, top-left origin)
 * to PDF point space (top-left origin) using the page's render
 * scale. Used for provenance + future Document AI calls.
 */
export function cssBboxToPdfPoints(
  bboxCss: { x: number; y: number; w: number; h: number },
  pageScale: number
): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: bboxCss.x / pageScale,
    y0: bboxCss.y / pageScale,
    x1: (bboxCss.x + bboxCss.w) / pageScale,
    y1: (bboxCss.y + bboxCss.h) / pageScale,
  };
}
