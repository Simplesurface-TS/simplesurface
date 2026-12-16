import { describe, expect, it } from "vitest";
import {
  computeWindow,
  effectiveAspect,
  estimatePageHeight,
  shouldMountPage,
  DEFAULT_PAGE_ASPECT,
  WINDOW_OVERSCAN,
  type PageWindow,
} from "../pdf-viewer-window";

describe("effectiveAspect", () => {
  it("returns the aspect unchanged at 0° / 180°", () => {
    expect(effectiveAspect(1.3, 0)).toBeCloseTo(1.3);
    expect(effectiveAspect(1.3, 180)).toBeCloseTo(1.3);
  });

  it("inverts the aspect at 90° / 270° (width/height swap)", () => {
    expect(effectiveAspect(2, 90)).toBeCloseTo(0.5);
    expect(effectiveAspect(2, 270)).toBeCloseTo(0.5);
  });

  it("falls back to the default aspect for invalid input", () => {
    expect(effectiveAspect(0, 0)).toBeCloseTo(DEFAULT_PAGE_ASPECT);
    expect(effectiveAspect(Number.NaN, 0)).toBeCloseTo(DEFAULT_PAGE_ASPECT);
    expect(effectiveAspect(-1, 0)).toBeCloseTo(DEFAULT_PAGE_ASPECT);
  });
});

describe("estimatePageHeight", () => {
  it("scales the height with the display width × aspect", () => {
    expect(estimatePageHeight(700, 1.3, 0)).toBe(910);
  });

  it("uses the inverted aspect when rotated 90°", () => {
    expect(estimatePageHeight(700, 2, 90)).toBe(350);
  });

  it("returns 0 for a non-positive width", () => {
    expect(estimatePageHeight(0, 1.3, 0)).toBe(0);
    expect(estimatePageHeight(-100, 1.3, 0)).toBe(0);
  });
});

describe("computeWindow", () => {
  it("defaults to a page-1 window when nothing is intersecting yet", () => {
    expect(computeWindow([], 50)).toEqual({ start: 1, end: 1 + WINDOW_OVERSCAN });
  });

  it("expands the visible range by the overscan and clamps to [1, numPages]", () => {
    // visible 10–12, overscan 2 → 8–14
    expect(computeWindow([10, 11, 12], 50)).toEqual({ start: 8, end: 14 });
  });

  it("clamps the lower bound to 1 near the start", () => {
    expect(computeWindow([1, 2], 50)).toEqual({ start: 1, end: 4 });
  });

  it("clamps the upper bound to numPages near the end", () => {
    expect(computeWindow([49, 50], 50)).toEqual({ start: 47, end: 50 });
  });

  it("handles an empty document", () => {
    expect(computeWindow([1], 0)).toEqual({ start: 1, end: 0 });
  });
});

describe("shouldMountPage", () => {
  const window: PageWindow = { start: 8, end: 14 };

  it("mounts only pages inside the window in the normal case", () => {
    expect(shouldMountPage(7, { isHidden: false, searchActive: false, window })).toBe(false);
    expect(shouldMountPage(8, { isHidden: false, searchActive: false, window })).toBe(true);
    expect(shouldMountPage(14, { isHidden: false, searchActive: false, window })).toBe(true);
    expect(shouldMountPage(15, { isHidden: false, searchActive: false, window })).toBe(false);
  });

  it("mounts NOTHING when the tab is hidden (backgrounded), regardless of window/search", () => {
    expect(shouldMountPage(10, { isHidden: true, searchActive: false, window })).toBe(false);
    expect(shouldMountPage(10, { isHidden: true, searchActive: true, window })).toBe(false);
  });

  it("mounts EVERY page during an active search (so doc-wide search finds all matches)", () => {
    expect(shouldMountPage(1, { isHidden: false, searchActive: true, window })).toBe(true);
    expect(shouldMountPage(999, { isHidden: false, searchActive: true, window })).toBe(true);
  });
});
