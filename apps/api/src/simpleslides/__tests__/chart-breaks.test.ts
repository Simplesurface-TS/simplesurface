/**
 * The chart pages that break a drawer if it gets them wrong (review-1383), drawn as a deck and as its .pptx: each
 * scatter measure read in its own scale and unit, a bubble's negative size refused, a line's labels in its workbook,
 * two bars in a tall slot as thick as their track, the dark ground's colours, the Bench's line_zero and the page's
 * strokes in the file.
 */
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { hex, type ChartEl, type Resolved } from "@simplesurface/shared/design";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { barRowsElements, barRowsIn } from "../bars.js";
import { chartWordsIn, kitPalette } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { BREAKS, BREAK_KIT, breakDeck } from "./fixtures/chart-breaks.js";
import { GALLERY, GALLERY_KIT, galleryDeck } from "./fixtures/chart-gallery.js";

const none = (async () => null) as unknown;
const htmlOnly: DeckPptxOptions = {
  layout: none as DeckPptxOptions["layout"],
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
};

type Built = ReturnType<typeof breakDeck>;

/** Each break page's slide id, by its name in BREAKS. */
const idOf = (name: string) =>
  `s_${String(Object.keys(BREAKS).indexOf(name) + 10).padStart(8, "0")}`;

const failuresOf = (r: Built, name: string) =>
  (r.checked.get(idOf(name))?.failures ?? []).map((f) => f.text);

const wordsOf = (r: Built, name: string) =>
  chartWordsIn(r.deck.slides.find((s) => s.id === idOf(name))!.html).split("|");

/** The .pptx's chart parts in slide order (one chart a page), each with its workbook's strings and its slide's XML. */
async function pptxCharts(r: Built, kit = BREAK_KIT) {
  const parts = unzipSync(new Uint8Array(await deckPptx(r.deck, { ...htmlOnly, kit })));
  const num = (name: string) => Number(/(\d+)\.\w+$/.exec(name)![1]);
  const slides = Object.keys(parts)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => num(a) - num(b));
  const out: { slide: number; chart: string; slideXml: string; strings: string[] }[] = [];
  slides.forEach((k) => {
    const rels = strFromU8(parts[k.replace("slides/", "slides/_rels/") + ".rels"]!);
    const target = /Target="(?:\/ppt|\.\.)\/charts\/(chart\d+\.xml)"/.exec(rels)?.[1];
    if (!target) return;
    const chart = strFromU8(parts[`ppt/charts/${target}`]!);
    const crels = strFromU8(parts[`ppt/charts/_rels/${target}.rels`]!);
    const book = /Target="\.\.\/embeddings\/([^"]+\.xlsx)"/.exec(crels)![1]!;
    const xlsx = unzipSync(parts[`ppt/embeddings/${book}`]!);
    const shared = xlsx["xl/sharedStrings.xml"];
    const strings = shared
      ? [...strFromU8(shared).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]!)
      : [];
    out.push({ slide: num(k), chart, slideXml: strFromU8(parts[k]!), strings });
  });
  return out;
}

/** The break page's chart, by its page's place in the deck (the cover is slide 1). */
const chartOf = (all: Awaited<ReturnType<typeof pptxCharts>>, name: string) =>
  all.find((c) => c.slide === Object.keys(BREAKS).indexOf(name) + 2)!;

const series = (xml: string) => [...xml.matchAll(/<c:ser>[\s\S]*?<\/c:ser>/g)].map((m) => m[0]);
const values = (xml: string, tag: string) =>
  [
    ...(new RegExp(`<c:${tag}>([\\s\\S]*?)</c:${tag}>`).exec(xml)?.[1] ?? "").matchAll(
      /<c:v>([^<]*)<\/c:v>/g
    ),
  ].map((m) => m[1]!);

/** A CSS property's value in the deck's stylesheet ("--d-lead" → "#…"). */
const cssVar = (css: string, name: string) =>
  hex(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)![1]!);

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("a scatter reads each of its measures in its own scale and unit (review-1383 #1)", () => {
  it("staff beside research in USD million: no scale check, and the staff axis says no 'million'", async () => {
    const r = breakDeck();
    expect(failuresOf(r, "scatter_staff_y").some((t) => /scale word alone/.test(t))).toBe(false);
    const words = wordsOf(r, "scatter_staff_y");
    expect(words).toContain("Staff");
    expect(words).toContain("Research spending, USD million");
    expect(words.join("|")).not.toMatch(/Staff, million/);
    const xml = chartOf(await pptxCharts(r), "scatter_staff_y").chart;
    const ys = series(xml).flatMap((x) => values(x, "yVal").filter(Boolean).map(Number));
    expect(ys.sort((a, b) => a - b)).toEqual([120, 300, 450, 900]);
  });

  it("a bubble sized by counts: no scale check, and each size is the count", async () => {
    const r = breakDeck();
    expect(failuresOf(r, "scatter_bubble").some((t) => /scale word alone/.test(t))).toBe(false);
    const xml = chartOf(await pptxCharts(r), "scatter_bubble").chart;
    expect(xml).toContain("<c:bubbleChart>");
    const sizes = series(xml).flatMap((s) => values(s, "bubbleSize").map(Number));
    expect(sizes.filter((v) => v > 0).sort((a, b) => a - b)).toEqual([120, 300, 450, 900]);
  });

  it("a measure in GW prints GW on its axis, and the other axis keeps its own unit", () => {
    const words = wordsOf(breakDeck(), "scatter_gw_y");
    expect(words).toContain("Plants run, GW");
    expect(words).toContain("Research spending, USD million");
  });

  it("an axis title that says its unit in brackets is printed as written, the unit once", () => {
    const words = wordsOf(breakDeck(), "scatter_titled");
    expect(words).toContain("Plants run (GW)");
    expect(words).toContain("Research spending (USD million)");
  });

  it("a slip inside one measure is still found: a bare 300 among USD million on the x axis", () => {
    const fails = failuresOf(breakDeck(), "scatter_mixed_x");
    expect(fails.some((t) => /"300" read a million times smaller/.test(t))).toBe(true);
  });

  it("a bubble's size below zero refuses the chart (sign_bubble)", () => {
    const r = breakDeck();
    expect(failuresOf(r, "scatter_neg_bubble")).toContainEqual(
      expect.stringMatching(/a point's size is below zero \(Epsilon, USD -2 million\)/)
    );
    expect(r.deck.slides.find((s) => s.id === idOf("scatter_neg_bubble"))!.html).not.toContain(
      "<svg"
    );
  });
});

describe("a line's labels in the .pptx (review-1383 #2)", () => {
  it("quarters: a native line chart, its categories the labels, its ends on the plot's edges", async () => {
    const { chart, strings, slideXml } = chartOf(await pptxCharts(breakDeck()), "line_multi_neg");
    // The frame's name is PptxGenJS's own once the chart part is set.
    expect(slideXml).toMatch(/<p:cNvPr [^>]*name="Chart 0"/);
    expect(slideXml).not.toContain("ss-chart");
    expect(chart).toContain("<c:lineChart>");
    expect(chart).not.toContain("<c:scatterChart>");
    expect(values(series(chart)[0]!, "cat")).toEqual(["Q1 2024", "Q2 2024", "Q3 2024", "Q4 2024"]);
    expect(chart).toMatch(/<c:crossBetween val="midCat"\/>/);
    expect(chart).not.toMatch(/<c:crossBetween val="between"\/>/);
    expect(strings).toEqual(expect.arrayContaining(["Q1 2024", "Q4 2024", "Index", "Peers"]));
  });

  it("years: a scatter with lines, its x column headed 'Year'", async () => {
    const { chart, strings } = chartOf(await pptxCharts(breakDeck()), "line_years_gap_dark");
    expect(chart).toContain("<c:scatterChart>");
    expect(values(chart, "xVal").map(Number)).toEqual([2020, 2022, 2023, 2030]);
    expect(strings).toContain("Year");
    expect(strings).not.toContain("x");
  });

  it("the focus line at 2.5px and the line beside it at 2px, as on the page", async () => {
    const { chart } = chartOf(await pptxCharts(breakDeck()), "line_multi_neg");
    const widths = series(chart).map((s) => Number(/<a:ln w="(\d+)"/.exec(s)![1]));
    // Drawn context first, focus last (on top): Peers, then Index.
    expect(series(chart).map((s) => /<c:tx>[\s\S]*?<c:v>([^<]*)<\/c:v>/.exec(s)![1])).toEqual([
      "Peers",
      "Index",
    ]);
    expect(widths[1]! / widths[0]!).toBeCloseTo(2.5 / 2, 2);
  });

  it("line_zero off reaches the file: the axis's minimum is the page's, not zero", async () => {
    const off: [string, unknown][] = [["setting:slides.line_zero", 0]];
    const snap: Snapshot = {
      version: 7,
      values: new Map(off),
      hashes: new Map(off.map(([k, v]) => [k, String(v)])),
    };
    setSnapshot(snap);
    const r = breakDeck();
    const words = wordsOf(r, "line_years_gap_dark");
    const lowest = Math.min(...words.filter((w) => /^\d+$/.test(w) && w.length < 4).map(Number));
    expect(lowest).toBeGreaterThan(0);
    const { chart } = chartOf(await pptxCharts(r), "line_years_gap_dark");
    expect(chart).toMatch(new RegExp(`<c:valAx>[\\s\\S]*?<c:min val="${lowest}"/>`));
  });
});

describe("two bars in a tall slot (review-1383 #3)", () => {
  const v = (text: string, value: number) =>
    ({
      kind: "literal",
      text,
      value,
      measure: { unit: null, currency: null, percent: false, scale: null },
      decimals: 0,
      key: text,
      refs: [],
    }) as unknown as Resolved;
  const at = { x: 0, y: 0, scale: 1, colour: () => "#336699" as const, font: "Inter" };

  it("a 560px slot keeps the gap at or below 500%, and the bar is the track's thickness", () => {
    const els = barRowsElements(
      barRowsIn(
        {
          title: "Output",
          items: [
            { label: "Plant A", value: v("420", 420) },
            { label: "Plant B", value: v("210", 210) },
          ],
        },
        () => ""
      ),
      { w: 1100, h: 560 },
      at
    );
    const chart = els.find((e): e is ChartEl => e.kind === "chart")!;
    const gap = chart.spec.options.barGapWidthPct as number;
    expect(gap).toBeLessThanOrEqual(500);
    const labels = chart.spec.data[0]!.labels!;
    expect(labels.filter(Boolean)).toEqual(["Plant B", "Plant A"]);
    const band = chart.plot.h / labels.length;
    const track = els.find((e) => e.kind === "rect")!;
    expect(band / (1 + gap / 100)).toBeCloseTo(track.kind === "rect" ? track.box.h : 0, 0);
  });

  it("the deck's file writes that gap, with no bar thicker than its track", async () => {
    const { chart } = chartOf(await pptxCharts(breakDeck()), "bars_two_tall");
    expect(Number(/<c:gapWidth val="(\d+)"/.exec(chart)![1])).toBeLessThanOrEqual(500);
  });
});

describe("the dark ground in the .pptx (review-1383 #4)", () => {
  it("bar rows: the focus bar in --d-lead, the rest in --d-context, the track in --d-track", async () => {
    const r = breakDeck();
    const { chart, slideXml } = chartOf(await pptxCharts(r), "bars_neg_dark");
    const css = r.deck.css;
    expect(chart).toContain(`<a:srgbClr val="${cssVar(css, "--d-lead")}"`);
    expect(chart).toContain(`<a:srgbClr val="${cssVar(css, "--d-context")}"`);
    expect(chart).not.toContain(`<a:srgbClr val="${cssVar(css, "--lead")}"`);
    expect(slideXml).toContain(`<a:srgbClr val="${cssVar(css, "--d-track")}"`);
  });

  it("a line in --d-lead", async () => {
    const r = breakDeck();
    const { chart } = chartOf(await pptxCharts(r), "line_years_gap_dark");
    expect(series(chart)[0]).toContain(`<a:srgbClr val="${cssVar(r.deck.css, "--d-lead")}"`);
  });
});

describe("the gallery's focus colours (review-1383 #4)", () => {
  it("the scatter's focus point is drawn in the accent, the rest in grey", async () => {
    const all = await pptxCharts(galleryDeck(), GALLERY_KIT);
    const xml = all.find((c) => c.slide === Object.keys(GALLERY).indexOf("scatter") + 2)!.chart;
    const [rest, focus] = series(xml);
    const accent = hex(kitPalette(GALLERY_KIT).accent);
    expect(focus).toContain("<c:v>Delta</c:v>");
    expect(focus).toContain(`<a:srgbClr val="${accent}"`);
    expect(rest).not.toContain(`<a:srgbClr val="${accent}"`);
  });
});
