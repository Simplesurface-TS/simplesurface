// @vitest-environment jsdom

/**
 * Click a figure to see the passage it comes from (3.5.14): which measured box is which figure, where its button and
 * card go. Pure maths and the page's own reading (words.ts), so no browser is needed.
 */
import { describe, expect, it } from "vitest";
import type { SlideBoxes } from "@simplesurface/shared";
import { SLIDES_CHANGE_LINES_DEFAULT } from "@simplesurface/shared";
import { cardPlace, defaultSlidesT, SPOT_MIN, spotRect, spotsOf } from "../figure-spots";
import { figureRefs } from "../words";

const page =
  '<section class="ss-slide"><header><h1 class="ss-title">Costs fell <b>fast</b></h1></header>' +
  '<main class="ss-body"><p>Costs fell <span class="fig" data-fig="A1:n2" data-src="A1">12<span class="fig-u">%</span></span>' +
  '<span class="ss-unit"> a year</span> to <span class="fig" data-fig="A1:n3">USD 70</span>.</p>' +
  '<div data-chart="c1"><span class="fig" data-fig="A1:n9">99</span></div>' +
  '<ul><li>Then <span class="fig" data-fig="S2:n1">4.2 GW</span></li></ul></main></section>';

describe("figureRefs — each run's figures as refs, in the server's runs", () => {
  it("reads every figure's data-fig in run order, through units and emphasis, never inside a chart", () => {
    expect(figureRefs(page)).toEqual([[], ["A1:n2", "A1:n3"], ["S2:n1"]]);
  });
  it("a page with no figures, or no page, has none", () => {
    expect(figureRefs('<h1 class="ss-title">Words</h1>')).toEqual([[]]);
    expect(figureRefs("")).toEqual([]);
  });
});

describe("spotsOf — the measured figures that have a card", () => {
  const rect = { x: 10, y: 20, w: 30, h: 10 };
  const boxes = {
    runs: [],
    figs: [
      { k: 1, i: 0, text: "12%", box: rect, lines: [rect] },
      { k: 1, i: 1, text: "USD 70", box: rect, lines: [rect, rect] },
      { k: 2, i: 0, text: "4.2 GW", box: rect, lines: [rect] },
      { k: 7, i: 0, text: "?", box: rect, lines: [rect] },
    ],
    charts: [],
  } as unknown as SlideBoxes;
  const card = { value: "", passage: "p", period: null, sources: [] };
  it("matches each box to its ref; a box with no ref or no card has no button", () => {
    const spots = spotsOf(boxes, page, { "A1:n2": card, "A1:n3": card });
    expect(spots.map((s) => [s.ref, s.text, s.lines.length])).toEqual([
      ["A1:n2", "12%", 1],
      ["A1:n3", "USD 70", 2],
    ]);
  });
});

describe("spotRect and cardPlace — easy to tap, always on screen", () => {
  it("a small figure's button grows about its centre to SPOT_MIN; a large one is padded", () => {
    expect(spotRect({ left: 100, top: 50, width: 6, height: 4 })).toEqual({
      left: 103 - SPOT_MIN / 2,
      top: 52 - SPOT_MIN / 2,
      width: SPOT_MIN,
      height: SPOT_MIN,
    });
    expect(spotRect({ left: 100, top: 50, width: 80, height: 40 })).toEqual({
      left: 97,
      top: 47,
      width: 86,
      height: 46,
    });
  });
  it("under the figure when it fits, over it when not, and never off a phone's screen", () => {
    const screen = { w: 375, h: 667 };
    expect(cardPlace({ left: 20, top: 100, bottom: 120 }, { w: 340, h: 200 }, screen)).toEqual({
      left: 20,
      top: 126,
    });
    // Near the right edge: pulled in; near the bottom: above the figure.
    expect(cardPlace({ left: 300, top: 600, bottom: 620 }, { w: 340, h: 200 }, screen)).toEqual({
      left: 375 - 340 - 8,
      top: 600 - 6 - 200,
    });
    // Taller than the room on either side: kept on screen.
    const tall = cardPlace({ left: 0, top: 100, bottom: 120 }, { w: 340, h: 640 }, screen);
    expect(tall.top).toBeGreaterThanOrEqual(8);
    expect(tall.top + 640).toBeLessThanOrEqual(667 - 8);
  });
});

describe("defaultSlidesT — a share link's lines, with no Bench to read", () => {
  it("fills the deck's default lines", () => {
    expect(defaultSlidesT("figure_open", { figure: "12%" })).toBe("12%: see where it comes from");
    expect(defaultSlidesT("figure_from")).toBe(SLIDES_CHANGE_LINES_DEFAULT.figure_from);
  });
});
