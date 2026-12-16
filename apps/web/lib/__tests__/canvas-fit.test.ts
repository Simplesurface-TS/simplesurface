// @vitest-environment node

/**
 * canvas-focus-zoom — unit tests for the focus-block fit helpers.
 *
 * The fit-options constant and bounds helper are the contract the
 * canvas-area focusBlock effect honors when it swaps setCenter for
 * fitBounds. Pinning the values here keeps the maxZoom / minZoom
 * clamps from silently drifting later (and lets future callers —
 * e.g. fit-to-selection — reuse the same shape).
 */

import { describe, expect, it, vi } from "vitest";
import {
  applyFocusBlock,
  blockToFocusBounds,
  canFitContent,
  FIT_ALL_MIN_ZOOM,
  FIT_OPTIONS_ANIMATED,
  FIT_OPTIONS_SNAP,
  FOCUS_BLOCK_OPTIONS,
  frameToBounds,
} from "../canvas-fit";

describe("FIT_OPTIONS_ANIMATED / FIT_OPTIONS_SNAP — toolbar Fit / Reset", () => {
  // Pre-existing toolbar buttons. Pinning here so the focus-zoom
  // commit doesn't accidentally re-tune the existing fit-all options.
  it("animated fit uses 300ms duration and can zoom out to the canvas floor", () => {
    expect(FIT_ALL_MIN_ZOOM).toBe(0.25);
    expect(FIT_OPTIONS_ANIMATED.padding).toBe(0.15);
    expect(FIT_OPTIONS_ANIMATED.duration).toBe(300);
    expect(FIT_OPTIONS_ANIMATED.minZoom).toBe(FIT_ALL_MIN_ZOOM);
    expect(FIT_OPTIONS_ANIMATED.maxZoom).toBe(1);
  });

  it("snap fit uses 0ms duration (no animation) and the same fit-all floor", () => {
    expect(FIT_OPTIONS_SNAP.duration).toBe(0);
    expect(FIT_OPTIONS_SNAP.minZoom).toBe(FIT_ALL_MIN_ZOOM);
    expect(FIT_OPTIONS_SNAP.maxZoom).toBe(1);
  });

  it("only enables fit-to-content actions when content exists", () => {
    expect(canFitContent(0)).toBe(false);
    expect(canFitContent(1)).toBe(true);
  });
});

describe("FOCUS_BLOCK_OPTIONS — canvas-focus-zoom contract", () => {
  // maxZoom 1.5 is load-bearing: tiny blocks (e.g. a skill-refusal
  // card at 240x160) would otherwise zoom to ~4x and feel jarring.
  // minZoom 0.5 keeps very large blocks from yanking the viewport
  // out to a useless overview.
  it("clamps zoom to 0.5..1.5 with 20% padding and 300ms animation", () => {
    expect(FOCUS_BLOCK_OPTIONS.padding).toBe(0.2);
    expect(FOCUS_BLOCK_OPTIONS.duration).toBe(300);
    expect(FOCUS_BLOCK_OPTIONS.minZoom).toBe(0.5);
    expect(FOCUS_BLOCK_OPTIONS.maxZoom).toBe(1.5);
  });
});

describe("blockToFocusBounds", () => {
  it("passes through explicit width / height when both are set", () => {
    expect(blockToFocusBounds({ x: 100, y: 50, width: 400, height: 300 })).toEqual({
      x: 100,
      y: 50,
      width: 400,
      height: 300,
    });
  });

  it("defaults to 320x200 when width / height are missing", () => {
    // CanvasBlock.width and height are optional on the shared shape;
    // some blocks (notes pre-resize, freshly-spawned text) don't set
    // them. fitBounds with width/height=undefined would divide by
    // zero on react-flow's side, so the helper fills sensible defaults.
    expect(blockToFocusBounds({ x: 0, y: 0 })).toEqual({
      x: 0,
      y: 0,
      width: 320,
      height: 200,
    });
  });

  it("defaults width independently of height", () => {
    expect(blockToFocusBounds({ x: 0, y: 0, height: 500 })).toEqual({
      x: 0,
      y: 0,
      width: 320,
      height: 500,
    });
    expect(blockToFocusBounds({ x: 0, y: 0, width: 500 })).toEqual({
      x: 0,
      y: 0,
      width: 500,
      height: 200,
    });
  });
});

describe("applyFocusBlock — canvas-area focus effect contract", () => {
  it("calls fitBounds with the block's bounds + FOCUS_BLOCK_OPTIONS, then consumes", () => {
    const fitBounds = vi.fn();
    const consume = vi.fn();

    applyFocusBlock({ x: 100, y: 50, width: 400, height: 300 }, fitBounds, consume);

    expect(fitBounds).toHaveBeenCalledTimes(1);
    expect(fitBounds).toHaveBeenCalledWith(
      { x: 100, y: 50, width: 400, height: 300 },
      FOCUS_BLOCK_OPTIONS
    );
    // The options object includes the load-bearing maxZoom 1.5 clamp.
    const opts = fitBounds.mock.calls[0]?.[1];
    expect(opts.maxZoom).toBe(1.5);
    expect(consume).toHaveBeenCalledTimes(1);
  });

  it("falls back to default dims when block.width / height are missing", () => {
    const fitBounds = vi.fn();
    const consume = vi.fn();

    applyFocusBlock({ x: 0, y: 0 }, fitBounds, consume);

    expect(fitBounds).toHaveBeenCalledWith(
      { x: 0, y: 0, width: 320, height: 200 },
      FOCUS_BLOCK_OPTIONS
    );
    expect(consume).toHaveBeenCalledTimes(1);
  });

  it("skips fitBounds when the block is undefined (deleted between click + effect)", () => {
    // If the user clicks Expand on a block and it's been deleted
    // before the effect fires, the effect's blocks.find(...) returns
    // undefined. We MUST still clear pendingFocusBlockId — otherwise
    // the canvas-store would sit in "pending" forever and re-fire on
    // the next blocks-mutation tick.
    const fitBounds = vi.fn();
    const consume = vi.fn();

    applyFocusBlock(undefined, fitBounds, consume);

    expect(fitBounds).not.toHaveBeenCalled();
    expect(consume).toHaveBeenCalledTimes(1);
  });
});

describe("frameToBounds — fit-to-all (regression)", () => {
  // Pre-existing helper. Quick sanity coverage so the focus-zoom
  // change doesn't accidentally break the fit-all math.
  it("returns null on empty input", () => {
    expect(frameToBounds([])).toBeNull();
  });

  it("envelopes two blocks with explicit dims", () => {
    const bounds = frameToBounds([
      // Cast through `as never` is fine — frameToBounds only reads
      // x/y/width/height, the rest of the CanvasBlock shape is
      // irrelevant here.
      { id: "a", x: 0, y: 0, width: 100, height: 50 } as never,
      { id: "b", x: 200, y: 100, width: 50, height: 50 } as never,
    ]);
    expect(bounds).toEqual({ x: 0, y: 0, width: 250, height: 150 });
  });
});
