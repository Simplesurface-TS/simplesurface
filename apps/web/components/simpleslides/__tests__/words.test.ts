// @vitest-environment jsdom

/**
 * The hand editor reads a slide's words with the browser's parser (words.ts), and the API maps them back with
 * htmlparser2 (apps/api simpleslides/hand.ts, proved there on every run of every fixture page). Two drawn pages of the
 * battery deck and the runs the API read from them (fixtures/battery-pages.json, written by the API's own reader): the
 * browser reads the very same runs.
 */
import { describe, expect, it } from "vitest";
import pages from "./fixtures/battery-pages.json";
import { chartCount, textWithoutMarks, typedOverEnd, wordRuns } from "../words";

describe("wordRuns: the browser reads the runs the API reads", () => {
  it("every run of both pages, stretch for stretch", () => {
    for (const p of pages.pages) {
      const runs = wordRuns(p.html);
      expect(runs.map((r) => r.segs)).toEqual(p.runs);
      // The title's runs first, then the body's; each figure between two stretches.
      expect(runs[0]!.title).toBe(true);
      for (const r of runs) expect(r.figs.length).toBe(r.segs.length - 1);
    }
  });

  it("a figure is read as drawn, for its locked chip; a page's charts are counted", () => {
    const runs = pages.pages.flatMap((p) => wordRuns(p.html));
    const figs = runs.flatMap((r) => r.figs);
    expect(figs.length).toBeGreaterThan(0);
    expect(figs.every((f) => /\d/.test(f))).toBe(true);
    expect(chartCount('<main class="ss-body"><div data-chart="c1"></div></main>')).toBe(1);
  });

  it("bold and italic inside a line are read through: one run, the full stop after the bold included", () => {
    const runs = wordRuns(
      `<h1 class="ss-title">NBC's <span class="ss-nb">host-led</span> show fits Analysis, with <em><span class="ss-nb">creator-led</span> status still open</em>.</h1>` +
        `<main class="ss-body"><p><strong>Underwrite first:</strong> connection is a <i>prerequisite</i>, rose <b><span class="fig" data-fig="S6:n3">70%</span> a decade</b>.</p><div class="ss-kicker">Label</div></main>`
    );
    expect(runs.map((r) => r.segs)).toEqual([
      ["NBC's host-led show fits Analysis, with creator-led status still open."],
      ["Underwrite first: connection is a prerequisite, rose ", " a decade."],
      ["Label"],
    ]);
    // A figure inside the bold part is still a locked figure.
    expect(runs[1]!.figs).toEqual(["70%"]);
    expect(runs[0]!.title).toBe(true);
  });

  it("nothing for a page with no words or no HTML", () => {
    expect(wordRuns("")).toEqual([]);
    expect(wordRuns('<section class="ss-slide">Cover</section>')).toEqual([]);
  });
});

describe("wordRuns: the page's bold and emphasised words, per stretch", () => {
  it("ranges of each stretch set inside inline emphasis, never the run's own element", () => {
    const [title, body] = wordRuns(
      '<h1 class="ss-title">Storage <em>grew fast</em> while <b>prices</b><b> fell</b>.</h1>' +
        '<main class="ss-body"><p>Rose <span class="fig" data-fig="A1:n1">4%</span> in <i>two years</i></p></main>'
    );
    expect(title!.segs).toEqual(["Storage grew fast while prices fell."]);
    expect(title!.tags).toEqual([
      [
        { from: 8, to: 17, tag: "em" },
        { from: 24, to: 35, tag: "b" },
      ],
    ]);
    expect(body!.segs).toEqual(["Rose ", " in two years"]);
    expect(body!.tags).toEqual([[], [{ from: 4, to: 13, tag: "i" }]]);
  });
});

describe("wordRuns: the cover's words", () => {
  it("its title, then its one sentence where a page's body is; the kicker and date are code's", () => {
    const runs = wordRuns(
      '<section class="ss-slide ss-cover"><div class="ss-cover-main"><div class="ss-kicker">For the board</div>' +
        '<h1 class="ss-title">Pods outlook</h1><div class="ss-sub">Demand rose <span class="fig" data-fig="A1:n1">4%</span> a year.</div>' +
        '<div class="ss-date">17 November 2026</div></div></section>'
    );
    expect(runs.map((r) => [r.title, r.segs, r.figs])).toEqual([
      [true, ["Pods outlook"], []],
      [false, ["Demand rose ", " a year."], ["4%"]],
    ]);
  });
});

describe("typedOverEnd: typing over a selected word keeps the space after it (staging walk, 26 Nov)", () => {
  it("leaves the spaces at the selection's end out of what is typed over", () => {
    // "fast " picked (a Windows double-click): typing replaces "fast" only.
    expect(typedOverEnd("Prices rose fast in 2025", 12, 17)).toBe(16);
    // A selection without a trailing space, a caret, and spaces alone are as they were.
    expect(typedOverEnd("Prices rose fast in 2025", 12, 16)).toBe(16);
    expect(typedOverEnd("Prices rose fast in 2025", 12, 12)).toBe(12);
    expect(typedOverEnd("a   b", 1, 4)).toBe(4);
  });
});

describe("textWithoutMarks: a figure reads without its source number", () => {
  it("drops every sup.ss-cite from a copy and leaves the page as it is", () => {
    const doc = new DOMParser().parseFromString(
      '<h1 class="ss-title">Costs could fall to <span class="fig" data-fig="A1:n1">USD 207<sup class="ss-cite">2</sup></span>/kWh; ' +
        '<span class="fig" data-fig="A1:n2">150<sup class="ss-cite">1,3</sup></span> GW<sup>a</sup></h1>',
      "text/html"
    );
    const h1 = doc.querySelector("h1")!;
    expect(textWithoutMarks(h1)).toBe("Costs could fall to USD 207/kWh; 150 GWa");
    expect(h1.querySelectorAll("sup.ss-cite")).toHaveLength(2);
    expect(textWithoutMarks(doc.querySelector("[data-fig='A1:n1']")!)).toBe("USD 207");
  });
});
