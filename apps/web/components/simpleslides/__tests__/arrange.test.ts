// @vitest-environment jsdom

/**
 * Move and resize on a slide (3.5.13), the pure half (arrange.ts): each part's box from the server's measured runs and
 * charts, and where a part being moved or resized snaps to (a guide within SNAP_PX, else the grid; Alt: free), kept on
 * the page; and the placement a drag gives.
 */

import { describe, expect, it } from "vitest";
import type { SlideBoxes, SlideRunBox } from "@simplesurface/shared";
import { GRID_PX, guidesFor, partBoxes, placeAfter, snapMove, snapResize } from "../arrange";

const font: SlideRunBox["font"] = {
  size: 20,
  lineHeight: 24,
  align: "left",
  color: "rgb(0, 0, 0)",
  bg: null,
  family: "Geist",
  weight: 400,
  italic: false,
  letterSpacing: 0,
  transform: "none",
};
const run = (k: number, title: boolean, segs: string[], box: SlideRunBox["box"]): SlideRunBox => ({
  k,
  title,
  segs,
  figs: segs.slice(1).map(() => "12%"),
  box,
  lines: [box],
  segLines: segs.map(() => [box]),
  font,
});

const HTML =
  `<section class="ss-slide"><header class="ss-head"><h1 class="ss-title">Costs keep falling</h1></header>` +
  `<main class="ss-body"><div data-part="b1" class="ss-row"><p>Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p><p>Second line.</p></div>` +
  `<figure data-part="b2" data-chart="c1"><svg></svg></figure><p data-part="b3">Note.</p></main></section>`;
const BOXES: SlideBoxes = {
  runs: [
    run(0, true, ["Costs keep falling"], { x: 64, y: 80, w: 640, h: 48 }),
    run(1, false, ["Costs fell ", " a year."], { x: 64, y: 200, w: 400, h: 24 }),
    run(2, false, ["Second line."], { x: 64, y: 230, w: 300, h: 24 }),
    run(3, false, ["Note."], { x: 64, y: 620, w: 80, h: 20 }),
  ],
  figs: [],
  charts: [{ box: { x: 640, y: 200, w: 560, h: 300 } }],
};

describe("partBoxes", () => {
  it("unions each part's runs and charts, title first, in page order", () => {
    expect(partBoxes(HTML, BOXES)).toEqual([
      { key: "t", box: { x: 64, y: 80, w: 640, h: 48 } },
      { key: "b1", box: { x: 64, y: 200, w: 400, h: 54 } },
      { key: "b2", box: { x: 640, y: 200, w: 560, h: 300 } },
      { key: "b3", box: { x: 64, y: 620, w: 80, h: 20 } },
    ]);
  });

  it("has nothing for a page with no body (the cover)", () => {
    expect(
      partBoxes(`<section class="ss-cover"><h1 class="ss-title">X</h1></section>`, BOXES)
    ).toEqual([]);
  });
});

describe("snapping", () => {
  const g = guidesFor([{ x: 640, y: 200, w: 560, h: 300 }]);

  it("a moved part's edge or centre comes to a guide within reach, and the guide is said", () => {
    // Its left edge 3px off the page's margin (64) and its top 4px off the other part's top (200).
    const s = snapMove({ x: 67, y: 204, w: 200, h: 40 }, g);
    expect(s.rect).toMatchObject({ x: 64, y: 200 });
    expect(s.lines).toEqual({ x: [64], y: [200] });
    // Its centre to the page's centre line (640): 100 wide, left at 588 → centre 638.
    expect(snapMove({ x: 588, y: 400, w: 100, h: 40 }, g).rect.x).toBe(590);
  });

  it("far from every guide, its edge comes to the grid; Alt places it exactly", () => {
    const s = snapMove({ x: 301, y: 403, w: 120, h: 40 }, g);
    expect(s.rect).toMatchObject({ x: 304, y: 400 });
    expect(s.rect.x % GRID_PX).toBe(0);
    expect(s.lines).toEqual({ x: [], y: [] });
    expect(snapMove({ x: 301, y: 403, w: 120, h: 40 }, g, true).rect).toMatchObject({
      x: 301,
      y: 403,
    });
  });

  it("never leaves the page", () => {
    expect(snapMove({ x: -300, y: 900, w: 200, h: 40 }, g, true).rect).toMatchObject({
      x: 0,
      y: 680,
    });
    expect(snapMove({ x: 1250, y: -10, w: 200, h: 40 }, g, true).rect).toMatchObject({
      x: 1080,
      y: 0,
    });
  });

  it("a resize brings the right edge to a guide, else the width to the grid; never too narrow or past the page", () => {
    const r = { x: 64, y: 200, w: 400, h: 54 };
    // Right edge 64 + 573 = 637, 3px off the page's centre line.
    expect(snapResize(r, 573, g)).toEqual({ rect: { ...r, w: 576 }, lines: { x: [640], y: [] } });
    expect(snapResize(r, 501, g).rect.w).toBe(504);
    expect(snapResize(r, 10, g).rect.w).toBe(80);
    expect(snapResize(r, 5000, g, true).rect.w).toBe(1216);
  });
});

describe("placeAfter", () => {
  it("adds the drag's shift to the part's own; a resize sets its width, a move keeps it", () => {
    const from = { x: 64, y: 200, w: 400, h: 54 };
    expect(placeAfter(undefined, from, { ...from, x: 96, y: 184 }, false)).toEqual({
      dx: 32,
      dy: -16,
    });
    expect(placeAfter({ dx: 10, dy: 0, w: 300 }, from, { ...from, x: 74 }, false)).toEqual({
      dx: 20,
      dy: 0,
      w: 300,
    });
    expect(placeAfter({ dx: 10, dy: 5 }, from, { ...from, w: 512 }, true)).toEqual({
      dx: 10,
      dy: 5,
      w: 512,
    });
  });
});
