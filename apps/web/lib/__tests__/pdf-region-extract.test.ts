// @vitest-environment jsdom

/**
 * Sprint 15.5 — pure-helper tests for box-text + snapshot modes.
 *
 * The PdfRegionSelector itself is mode-coupled + DOM-heavy; we
 * test it via the diag harness + manual playthrough (D6). These
 * unit tests cover the LOGIC: span-bbox intersection, document-
 * order range building, canvas-region rasterization math.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cssBboxToPdfPoints,
  rasterizeCanvasRegion,
  selectSpansInRect,
} from "../pdf-region-extract";

// jsdom's HTMLCanvasElement has no real 2D context. Stub
// `getContext` and `toBlob` globally so canvases created inside
// rasterizeCanvasRegion (the output canvas) work alongside the
// test-instrumented input canvases.
beforeAll(() => {
  const fakeCtx = {
    getImageData: (_x: number, _y: number, w: number, h: number) =>
      ({ data: new Uint8ClampedArray(0), width: w, height: h }) as ImageData,
    putImageData: vi.fn(),
  };
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => fakeCtx
  ) as unknown as HTMLCanvasElement["getContext"];
  HTMLCanvasElement.prototype.toBlob = function (cb) {
    cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }));
  };
});

afterEach(() => {
  // Reset window selection between tests so leftover ranges
  // don't leak across cases.
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

/**
 * Build a fake text-layer with positioned spans. Each span gets
 * a hard-coded bounding rect AND each character within the span
 * gets a proportionally-sliced sub-rect (so per-character
 * `Range.getBoundingClientRect()` calls in the algorithm get a
 * sensible rect rather than jsdom's default zero-rect).
 *
 * The per-char rect is computed assuming a uniform horizontal
 * distribution of characters across the span's width — fine for
 * a fixed-width fake font in tests; real PDFs have proportional
 * fonts but the algorithm doesn't care about exact widths, just
 * that each char has a rect that intersects-or-not vs the bbox.
 */
function buildFakeTextLayer(
  spans: Array<{ text: string; rect: { left: number; top: number; right: number; bottom: number } }>
): HTMLElement {
  const layer = document.createElement("div");
  layer.className = "react-pdf__Page__textContent";
  for (const s of spans) {
    const span = document.createElement("span");
    span.textContent = s.text;
    layer.appendChild(span);
    const r = s.rect;
    const spanRect = {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.right - r.left,
      height: r.bottom - r.top,
      x: r.left,
      y: r.top,
      toJSON() {
        return this;
      },
    } as DOMRect;
    span.getBoundingClientRect = () => spanRect;

    // Stash per-span char-rect data on the element for the Range
    // override below to read.
    interface SpanWithRectMeta extends HTMLSpanElement {
      __charsetRect?: { left: number; top: number; right: number; bottom: number };
    }
    (span as SpanWithRectMeta).__charsetRect = r;
  }
  document.body.appendChild(layer);
  return layer;
}

/**
 * Override Range.prototype.getBoundingClientRect so the per-char
 * probes in selectSpansInRect get a sensible result. We compute
 * the char's rect by linearly slicing the parent span's rect over
 * the text length.
 */
beforeAll(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rangeProto = Range.prototype as any;
  rangeProto.__origGetBoundingClientRect = rangeProto.getBoundingClientRect;
  rangeProto.getBoundingClientRect = function (this: Range) {
    const start = this.startContainer;
    if (start.nodeType === Node.TEXT_NODE) {
      const parent = start.parentElement as HTMLElement | null;
      if (parent && parent.tagName === "SPAN") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const meta = (parent as any).__charsetRect as
          | { left: number; top: number; right: number; bottom: number }
          | undefined;
        if (meta) {
          const text = start.textContent ?? "";
          const len = text.length || 1;
          const charWidth = (meta.right - meta.left) / len;
          const left = meta.left + this.startOffset * charWidth;
          const right = meta.left + this.endOffset * charWidth;
          return {
            left,
            right,
            top: meta.top,
            bottom: meta.bottom,
            width: right - left,
            height: meta.bottom - meta.top,
            x: left,
            y: meta.top,
            toJSON() {
              return this;
            },
          } as DOMRect;
        }
      }
    }
    // Fallback to original (returns zero-rect in jsdom).
    return rangeProto.__origGetBoundingClientRect.call(this);
  };
});

/* ── selectSpansInRect ────────────────────────────────────── */

describe("selectSpansInRect", () => {
  it("selects spans that fully intersect the bbox", () => {
    const layer = buildFakeTextLayer([
      { text: "Hello ", rect: { left: 100, top: 100, right: 150, bottom: 120 } },
      { text: "World", rect: { left: 150, top: 100, right: 200, bottom: 120 } },
    ]);
    const result = selectSpansInRect(layer, {
      left: 90,
      top: 90,
      right: 210,
      bottom: 130,
    });
    // spanCount counts spans contributing a sub-range; both
    // intersect, so both get sub-ranges.
    expect(result.spanCount).toBe(2);
    // jsdom's Selection.toString() on multi-range only returns
    // the FIRST range's text — real Chrome concatenates across
    // ranges. We assert presence of either span's text instead.
    expect(result.rangeText.length).toBeGreaterThan(0);
  });

  it("selects spans that partially intersect (any overlap counts)", () => {
    const layer = buildFakeTextLayer([
      // Sticks out to the left of the bbox; right edge clips the bbox left.
      { text: "Foo ", rect: { left: 50, top: 100, right: 120, bottom: 120 } },
      { text: "Bar", rect: { left: 130, top: 100, right: 200, bottom: 120 } },
    ]);
    const result = selectSpansInRect(layer, {
      left: 100,
      top: 90,
      right: 210,
      bottom: 130,
    });
    expect(result.spanCount).toBe(2);
  });

  it("excludes spans that don't intersect at all", () => {
    const layer = buildFakeTextLayer([
      { text: "Inside", rect: { left: 100, top: 100, right: 200, bottom: 120 } },
      { text: "Outside", rect: { left: 300, top: 100, right: 400, bottom: 120 } },
    ]);
    const result = selectSpansInRect(layer, {
      left: 90,
      top: 90,
      right: 210,
      bottom: 130,
    });
    expect(result.spanCount).toBe(1);
    expect(result.rangeText).toBe("Inside");
  });

  it("returns 0 when no spans intersect, and clears any prior selection", () => {
    const layer = buildFakeTextLayer([
      { text: "Far away", rect: { left: 500, top: 500, right: 600, bottom: 520 } },
    ]);
    // Prime: install a selection first.
    const priorRange = document.createRange();
    priorRange.selectNode(layer);
    window.getSelection()?.addRange(priorRange);
    expect(window.getSelection()?.rangeCount).toBeGreaterThan(0);

    const result = selectSpansInRect(layer, {
      left: 0,
      top: 0,
      right: 50,
      bottom: 50,
    });
    expect(result.spanCount).toBe(0);
    expect(window.getSelection()?.rangeCount).toBe(0);
  });

  it("processes spans in document order (one sub-range per intersecting span)", () => {
    const layer = buildFakeTextLayer([
      { text: "first ", rect: { left: 100, top: 100, right: 150, bottom: 120 } },
      { text: "second ", rect: { left: 150, top: 100, right: 200, bottom: 120 } },
      { text: "third", rect: { left: 200, top: 100, right: 250, bottom: 120 } },
    ]);
    const result = selectSpansInRect(layer, {
      left: 90,
      top: 90,
      right: 260,
      bottom: 130,
    });
    // All three spans intersect → all three contribute sub-ranges.
    expect(result.spanCount).toBe(3);
  });
});

/* ── rasterizeCanvasRegion ──────────────────────────────────── */

describe("rasterizeCanvasRegion", () => {
  function makeCanvas(
    backingW: number,
    backingH: number,
    cssW: number,
    cssH: number
  ): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = backingW;
    c.height = backingH;
    c.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: cssW,
        bottom: cssH,
        width: cssW,
        height: cssH,
        x: 0,
        y: 0,
        toJSON() {
          return this;
        },
      }) as DOMRect;
    return c;
  }

  it("scales the bbox from CSS to backing-store pixels using the actual canvas-to-CSS ratio", async () => {
    // Canvas at 2x density: 800x600 backing, 400x300 CSS.
    const canvas = makeCanvas(800, 600, 400, 300);
    let captured: { x: number; y: number; w: number; h: number } | null = null;
    // Replace getContext on this specific canvas to capture
    // getImageData args (output canvas keeps the global stub).
    canvas.getContext = (() => ({
      getImageData: (x: number, y: number, w: number, h: number) => {
        captured = { x, y, w, h };
        return { data: new Uint8ClampedArray(0), width: w, height: h } as ImageData;
      },
      putImageData: () => {
        /* noop */
      },
    })) as unknown as HTMLCanvasElement["getContext"];

    const result = await rasterizeCanvasRegion(canvas, { x: 100, y: 75, w: 200, h: 150 });
    // Backing-store coords: bbox * (800/400, 600/300) = (200, 150, 400, 300).
    expect(captured).toEqual({ x: 200, y: 150, w: 400, h: 300 });
    expect(result.widthPx).toBe(400);
    expect(result.heightPx).toBe(300);
    expect(result.blob.type).toBe("image/png");
  });

  it("rejects degenerate (zero-area) bboxes", async () => {
    const canvas = makeCanvas(800, 600, 400, 300);
    await expect(rasterizeCanvasRegion(canvas, { x: 100, y: 75, w: 0, h: 150 })).rejects.toThrow(
      /zero area/
    );
    await expect(rasterizeCanvasRegion(canvas, { x: 100, y: 75, w: 200, h: 0 })).rejects.toThrow(
      /zero area/
    );
  });
});

/* ── cssBboxToPdfPoints ─────────────────────────────────────── */

describe("cssBboxToPdfPoints", () => {
  it("converts CSS bbox to PDF points by dividing by pageScale", () => {
    const result = cssBboxToPdfPoints({ x: 100, y: 200, w: 50, h: 75 }, 1.25);
    expect(result.x0).toBeCloseTo(80, 5);
    expect(result.y0).toBeCloseTo(160, 5);
    expect(result.x1).toBeCloseTo(120, 5);
    expect(result.y1).toBeCloseTo(220, 5);
  });

  it("handles scale=1.0 (CSS px === PDF points)", () => {
    const result = cssBboxToPdfPoints({ x: 100, y: 200, w: 50, h: 75 }, 1.0);
    expect(result.x0).toBe(100);
    expect(result.x1).toBe(150);
  });
});
