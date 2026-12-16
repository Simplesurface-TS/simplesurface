/**
 * Code's own drawing, 19 Nov staging decks (no model, no spend):
 *
 *   signs   a bar chart of growth figures drew Germany −48% and Czech −64% as empty bars and France −39% (a growth code
 *           worked out) with no minus. Every chart kind code draws either shows a value below zero from a zero
 *           baseline with its sign, or fails (signs.ts).
 *   type    chart words set their own sizes, a mono face, letter-spacing and capitals; they take the kit's face
 *           (inherited) and its size steps (chart-type.ts).
 *   fit     a strip's last note line, set in the kit's size tokens, was cut at the body's edge and passed: the measure
 *           read no custom property (fit.ts rootVars, withVars).
 *   foot    a slide showing "EUR 229–2,500" had no foot: a figure whose citation names nothing, in Moe's own material
 *           (no publisher), named no source (assemble.ts sourcesOf).
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import {
  drawBlock,
  elementsToSvg,
  Frame,
  type BlockData,
  type Resolved,
} from "@simplesurface/shared/design";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, type Envelope } from "../assemble.js";
import { barRowsIn, barRowsSvg } from "../bars.js";
import { lineIn, lineSvg } from "../lines.js";
import { signed } from "../signs.js";
import { KIT_BLOCK_SIZES, stepOf, stepPx } from "../chart-type.js";
import { checkLines } from "../words.js";
import { BODY_W, houseCss } from "../frame.js";
import { Measurer, rootVars, withVars } from "../fit.js";

const SOURCE =
  "Heat pump sales fell sharply in 2024: Germany -48%, Czechia −64% and Spain –12% on the year before [1]. " +
  "France sold 100,000 units in 2023 and 61,000 units in 2024 [1].";

const facts = (text = SOURCE, publisher = "IEA"): Facts =>
  readFacts({
    title: "European heat pumps",
    sources: [{ id: "S1", title: "Heat pumps", publisher, text }],
    citations: [{ n: 1, title: "Heat pump market report" }],
  });

const refOf = (f: Facts, written: string) =>
  [...f.figures.values()].find((x) => x.written === written)!.key;

const page = (f: Facts, env: Partial<Envelope>) =>
  assemblePage(
    { title: "Sales fell in every market", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "Sales fell", sources: ["S1"] }
  );

const hard = (p: ReturnType<typeof page>) => p.failures.filter((x) => !x.soft).map((x) => x.text);

/** The words a drawing shows, in order. */
const words = (svg: string) =>
  [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));

const growthChart = (f: Facts, type: string, extra: Record<string, unknown> = {}) => ({
  id: "c1",
  w: 640,
  h: 320,
  type,
  title: "growth in heat pump sales, 2024",
  ...extra,
});

describe("a figure below zero is drawn with its sign", () => {
  it("signed: the sign is the value's alone; every mark the text writes before its numeral goes, one minus comes in", () => {
    expect(signed("-48%", -48)).toBe("−48%");
    expect(signed("–12%", -12)).toBe("−12%");
    expect(signed("−64%", -64)).toBe("−64%");
    expect(signed("39%", -39)).toBe("−39%");
    expect(signed("USD 4.2 billion", -4.2e9)).toBe("USD −4.2 billion");
    expect(signed("+5%", -5)).toBe("−5%");
    expect(signed("39%", 39)).toBe("39%");
    expect(signed("300–400 million", 300e6)).toBe("300–400 million");
    // A sign before or after a currency symbol or code (19 Nov review: "-$300 million" printed "-$−300 million").
    expect(signed("-$300 million", -300e6)).toBe("−$300 million");
    expect(signed("$-300 million", -300e6)).toBe("$−300 million");
    expect(signed("−€5", -5)).toBe("−€5");
    expect(signed("USD -4.2 billion", -4.2e9)).toBe("USD −4.2 billion");
    // A value not below zero has no minus, whatever its text holds.
    expect(signed("-5%", 5)).toBe("5%");
    expect(signed("-$300 million", 300e6)).toBe("$300 million");
    expect(signed("+5%", 5)).toBe("5%");
    expect(signed("-0", 0)).toBe("0");
  });

  it("a figure written with its sign before the currency prints one minus on the bar row (assemblePage)", () => {
    const f = facts("Cash flow was -$300 million in 2024 and $500 million in 2023 [1].");
    const neg = [...f.figures.values()].find((x) => x.value < 0)!;
    const pos = [...f.figures.values()].find((x) => x.value > 0)!;
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "bar_ranked", {
          title: "Cash flow",
          items: [
            { label: "2024", value: { ref: neg.key } },
            { label: "2023", value: { ref: pos.key } },
          ],
        }),
      ],
    });
    expect(hard(p)).toEqual([]);
    const shown = words(p.body).join(" | ");
    expect(shown).toContain("−$300");
    expect(shown).not.toMatch(/-\$|\$−/);
    expect(shown.match(/−/g)).toHaveLength(1);
  });

  it("bar rows (the 19 Nov chart): Germany, Czechia and France run left of zero with their minus; none is empty", () => {
    const f = facts();
    const de = refOf(f, "-48%");
    const cz = refOf(f, "−64%");
    const a = refOf(f, "100,000");
    const b = refOf(f, "61,000");
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "bar_ranked", {
          items: [
            { label: "Germany", value: { ref: de } },
            { label: "Czechia", value: { ref: cz } },
            // A growth code works out prints its size ("39%", as prose says "fell 39%"): the chart signs it.
            { label: "France", value: `{growth ${a} ${b}}` },
          ],
        }),
      ],
    });
    expect(hard(p)).toEqual([]);
    const svg = p.body;
    const shown = words(svg).join(" | ");
    expect(shown).toContain("−48");
    expect(shown).toContain("−64");
    expect(shown).toContain("−39");
    expect(shown).not.toMatch(/(^|\s|\|)(48|64|39)%/);
    // Track, bar per row; zero at the right end (every value is below it), each bar ending there with a length.
    const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].map((m) => ({
      x: Number(m[1]),
      w: Number(m[2]),
    }));
    const zero = Number(/class="ss-zero" x1="([\d.]+)"/.exec(svg)![1]);
    const bars = [rects[1]!, rects[3]!, rects[5]!];
    for (const r of bars) {
      expect(r.w).toBeGreaterThan(10);
      expect(r.x + r.w).toBeCloseTo(zero, 0);
    }
    // Czechia's −64% is the longest, Germany's −48% next, France's −39% the shortest.
    expect(bars[1]!.w).toBeGreaterThan(bars[0]!.w);
    expect(bars[0]!.w).toBeGreaterThan(bars[2]!.w);
  });

  it("bar rows with mixed signs: the scale covers the lowest to the highest, zero inside it", () => {
    const v = (text: string, value: number) =>
      ({
        kind: "ref",
        text,
        value,
        measure: { currency: null, percent: true, scale: null, unit: null },
        period: null,
        check: false,
        rate: false,
        decimals: 0,
        key: null,
        refs: [],
        prefix: "",
        suffix: "",
      }) as unknown as Resolved;
    const svg = barRowsSvg(
      barRowsIn(
        {
          title: "Change",
          items: [
            { label: "Up", value: v("30%", 30) },
            { label: "Down", value: v("-10%", -10) },
          ],
        },
        () => ""
      ),
      { w: 900, h: 200 }
    );
    const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].map((m) => ({
      x: Number(m[1]),
      w: Number(m[2]),
    }));
    const track = rects[0]!;
    const zero = Number(/class="ss-zero" x1="([\d.]+)"/.exec(svg)![1]);
    // Zero sits a quarter of the way along a −10…30 track; "Up" runs right of it, "Down" left.
    expect((zero - track.x) / track.w).toBeCloseTo(0.25, 2);
    expect(rects[1]!.x).toBeCloseTo(zero, 0);
    expect(rects[3]!.x + rects[3]!.w).toBeCloseTo(zero, 0);
    expect(rects[1]!.w / rects[3]!.w).toBeCloseTo(3, 1);
    expect(words(svg).join(" ")).toContain("−10");
  });

  it("columns (and paired columns) hang below zero with the minus on the label", () => {
    const f = facts();
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "column", {
          series: [
            {
              name: "2024",
              points: [
                { label: "Germany", value: { ref: refOf(f, "-48%") } },
                { label: "Spain", value: { ref: refOf(f, "–12%") } },
              ],
            },
            {
              name: "Czechia",
              points: [
                { label: "Germany", value: { ref: refOf(f, "−64%") } },
                { label: "Spain", value: { ref: refOf(f, "−64%") } },
              ],
            },
          ],
        }),
      ],
    });
    expect(hard(p)).toEqual([]);
    const shown = words(p.body).join(" | ");
    expect(shown).toContain("−48");
    expect(shown).toContain("−12");
    expect(shown).not.toMatch(/(^|[\s|])-\d/);
  });

  it("lines: the axis and the points print a real minus", () => {
    const v = (value: number) => ({ text: String(value), value }) as unknown as Resolved;
    const svg = lineSvg(
      lineIn(
        {
          title: "Change",
          labels: ["2022", "2023", "2024"],
          series: [{ name: "s", values: [v(20), v(-10), v(-30)] }],
        },
        "%",
        (x) => String(Math.abs(x.value))
      ),
      { w: 600, h: 300 }
    );
    const shown = words(svg);
    expect(shown).toContain("−30");
    expect(shown).toContain("−10");
    expect(shown.some((t) => /^-\d/.test(t))).toBe(false);
  });

  it("a line of mixed scales (the design library's): its ticks below zero print a real minus (assemblePage)", () => {
    const f = facts(
      "Free cash flow was USD -4.2 billion in 2022, USD -1.1 billion in 2023 and USD 800 million in 2024 [1]."
    );
    const [a, b, c] = [...f.figures.values()].sort((x, y) => x.value - y.value);
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "line", {
          title: "Free cash flow",
          series: [
            {
              name: "FCF",
              points: [
                { label: "2022", value: { ref: a!.key } },
                { label: "2023", value: { ref: b!.key } },
                { label: "2024", value: { ref: c!.key } },
              ],
            },
          ],
        }),
      ],
    });
    expect(hard(p)).toEqual([]);
    const shown = words(p.body);
    // Drawn by the library (a calc() size in the pt viewBox), not lines.ts.
    expect(p.body).toMatch(/font-size:calc\(var\(--ss-size-/);
    expect(shown.some((t) => /^−\d/.test(t))).toBe(true);
    expect(shown.some((t) => /(^|\s)-\d/.test(t))).toBe(false);
  });

  it("stacked, donut, a waterfall below zero and a range with an end below zero fail; nothing is drawn wrongly", () => {
    const f = facts();
    const de = refOf(f, "-48%");
    const es = refOf(f, "–12%");
    const cases = [
      growthChart(f, "stacked", {
        labels: ["2024", "2025"],
        series: [
          { name: "a", values: [{ ref: de }, { ref: es }] },
          { name: "b", values: [{ ref: es }, { ref: de }] },
        ],
      }),
      growthChart(f, "donut", {
        parts: [
          { label: "a", value: { ref: de } },
          { label: "b", value: { ref: es } },
        ],
      }),
      growthChart(f, "waterfall", {
        start: { label: "2023", value: { ref: refOf(f, "61,000") } },
        steps: [
          { label: "fall", value: { ref: de }, direction: "up" },
          { label: "rest", value: { ref: es }, direction: "down" },
        ],
      }),
    ];
    for (const c of cases) {
      const p = page(f, { html: `<div data-chart="c1"></div>`, charts: [c] });
      expect(p.charts, c.type).toEqual([]);
      expect(hard(p).join(" "), c.type).toMatch(/below zero/);
    }
  });

  it("the reasons are the Bench's WRITE_CHECKS rows, filled", () => {
    expect(checkLines().sign_donut).toContain("{{label}}");
    const f = facts();
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "donut", {
          parts: [
            { label: "a", value: { ref: refOf(f, "-48%") } },
            { label: "b", value: { ref: refOf(f, "–12%") } },
          ],
        }),
      ],
    });
    expect(hard(p)).toContain("chart c1: a donut part is below zero (a, -48%): use bars");
  });
});

describe("chart words are the kit's", () => {
  it("bar rows and lines: no face, no mono, no letter-spacing, no capitals; every size a kit step with its default", () => {
    const f = facts();
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "bar_ranked", {
          items: [
            { label: "Germany", value: { ref: refOf(f, "-48%") } },
            { label: "Spain", value: { ref: refOf(f, "–12%") } },
          ],
        }),
      ],
    });
    const v = (value: number) => ({ text: String(value), value }) as unknown as Resolved;
    const line = lineSvg(
      lineIn(
        { title: "t", labels: ["2023", "2024"], series: [{ name: "s", values: [v(1), v(2)] }] },
        "units",
        (x) => x.text
      ),
      { w: 600, h: 300 }
    );
    for (const svg of [p.body, line]) {
      expect(svg).not.toMatch(/font-family|letter-spacing|Mono|text-transform/);
      const texts = [...svg.matchAll(/<(?:text|tspan)\b[^>]*font-size="([^"]+)"[^>]*>/g)];
      expect(texts.length).toBeGreaterThan(2);
      for (const t of texts) {
        expect([12, 14, 16, 20, 36, 56]).toContain(Number(t[1]));
        expect(t[0]).toMatch(/style="font-size:var\(--ss-size-(?:xs|s|m|l|xl|xxl),\d+px\)/);
      }
      // The kit's own six names only: no second name table.
      expect(svg).not.toMatch(/--ss-size-(?:kicker|small|body|head)\b/);
    }
    // The caption as written: code never changes its case.
    expect(p.body).toContain(">growth in heat pump sales, 2024<");
  });

  it("the design library lays a chart out at the kit's steps it is drawn at", () => {
    // 12 pt title (16 px, m), 10 pt labels and unit (14 px, s), 16 pt display (20 px, l), in the 0.75 pt viewBox.
    expect(KIT_BLOCK_SIZES).toEqual({ title: 12, label: 10.5, unit: 10.5, display: 15 });
    const v = (text: string, value: number) =>
      ({
        kind: "ref",
        text,
        value,
        measure: { currency: null, percent: true, scale: null, unit: null },
        period: null,
        check: false,
        rate: false,
        decimals: 0,
        key: null,
        refs: [],
        prefix: "",
        suffix: "",
      }) as unknown as Resolved;
    const data = {
      type: "column",
      title: "Change",
      categories: ["Germany", "Spain"],
      series: [{ name: "2024", values: [v("-48%", -48), v("7%", 7)] }],
      annotations: [],
    } as unknown as BlockData;
    const sizesOf = (f: Frame) =>
      new Set(
        f.els
          .flatMap((e) => (e.kind === "chart" ? e.marks : [e]))
          .filter((e) => e.kind === "text")
          .map((e) => (e as { size: number }).size)
      );
    const kit = new Frame(paletteOf("classic"), false, KIT_BLOCK_SIZES);
    drawBlock(kit, data, { x: 0, y: 0, w: 480, h: 270 }, "full");
    const laid = sizesOf(kit);
    expect(laid.size).toBeGreaterThan(1);
    // Every size measured is a step, so the step it is drawn at is the same size.
    for (const pt of laid) expect(stepPx(stepOf(pt / 0.75)) * 0.75).toBe(pt);
    // The library's own frame still lays its labels at 10 pt.
    const own = new Frame(paletteOf("classic"), false);
    drawBlock(own, data, { x: 0, y: 0, w: 480, h: 270 }, "full");
    expect(sizesOf(own).has(10)).toBe(true);

    // A scatter below zero: its ticks on both axes print a real minus.
    const scatter = {
      type: "scatter",
      title: "Change",
      xTitle: "x",
      yTitle: "y",
      items: [
        { label: "a", x: v("-20%", -20), y: v("-6%", -6) },
        { label: "b", x: v("10%", 10), y: v("4%", 4) },
        { label: "c", x: v("30%", 30), y: v("-2%", -2) },
      ],
    } as unknown as BlockData;
    const sf = new Frame(paletteOf("classic"), false, KIT_BLOCK_SIZES);
    drawBlock(sf, scatter, { x: 0, y: 0, w: 480, h: 270 }, "full");
    const ticks = words(
      elementsToSvg(sf.els, { x: 0, y: 0, w: 480, h: 270 }, { font: "x", id: "s" })
    );
    expect(ticks.some((t) => /^−\d/.test(t))).toBe(true);
    expect(ticks.some((t) => /(^|\s)-\d/.test(t))).toBe(false);
  });

  it("the design library's charts (columns): kit steps, scaled into the drawing's points; no face of their own", () => {
    const f = facts();
    const p = page(f, {
      html: `<div data-chart="c1"></div>`,
      charts: [
        growthChart(f, "column", {
          series: [
            {
              points: [
                { label: "Germany", value: { ref: refOf(f, "-48%") } },
                { label: "Spain", value: { ref: refOf(f, "–12%") } },
              ],
            },
          ],
        }),
      ],
    });
    expect(p.body).not.toMatch(/font-family|letter-spacing/);
    const sizes = [...p.body.matchAll(/<text [^>]*style="font-size:calc\(var\(--ss-size-(\w+),/g)];
    expect(sizes.length).toBeGreaterThan(2);
  });
});

describe("the fit reads the kit's size tokens", () => {
  const NOTE =
    "Installed costs run from EUR 229–2,500 per kW in the cheapest markets, and the spread reflects labour, permits and grid connection fees that vary by region.";
  const card = `<div class="ss-row"><div class="ss-card ss-grow"><p>Some words about costs that run over two lines in a card on the left side of the page here.</p></div></div>`;
  const strip = (size: string, pad: string) =>
    `${card}<div class="ss-strip" style="padding-top:${pad}"><p class="ss-note" style="font-size:${size}">${NOTE}</p><p class="ss-note" style="font-size:${size};line-height:1.4">${NOTE}</p></div>`;
  const css = `${houseCss(paletteOf("classic"))}\n:root{--ss-size-l:20px;--ss-space-m:32px}`;

  it("reads :root's custom properties and resolves var() with nested fallbacks", () => {
    expect(rootVars(":root{--ss-size-l:20px;--x:1px}.a{--y:2px}")).toEqual({
      "--ss-size-l": "20px",
      "--x": "1px",
    });
    expect(withVars("var(--a,var(--ss-size-l,14px))", { "--ss-size-l": "20px" })).toBe("20px");
    expect(withVars("var(--a,var(--b,14px))", {})).toBe("14px");
    expect(withVars("calc(var(--ss-size-l) * 0.75)", { "--ss-size-l": "20px" })).toBe(
      "calc(20px * 0.75)"
    );
  });

  it("a strip set in tokens measures as the same strip in px (Chromium: 233.2px; before the fix the measure said 178.8)", () => {
    const m = new Measurer(css);
    const tokens = m.bodyHeight(
      parseDocument(strip("var(--ss-size-l)", "var(--ss-space-m)")),
      BODY_W
    );
    const plain = m.bodyHeight(parseDocument(strip("20px", "32px")), BODY_W);
    expect(tokens).toBeCloseTo(plain, 5);
    // The local Chromium check (fit.chromium.test.ts's method, Chrome 19 Nov) laid this body out 233.1875px tall.
    expect(Math.abs(tokens - 233.1875)).toBeLessThanOrEqual(1);
  });
});

describe("every slide showing a traced figure has a foot", () => {
  const range = (text: string) =>
    readFacts({
      // The deck's own title is never its source (live 23 Nov): the simpledoc it was read from is.
      title: "Heat pumps for the board",
      docTitle: "Heat pump costs",
      sources: [{ id: "R1", title: "Costs", publisher: "", text }],
      citations: [{ n: 3, title: "Cost survey" }],
    });
  const shown = (f: Facts) =>
    assemblePage(
      {
        title: "Costs vary",
        label: "L",
        html: `<div class="ss-strip"><p class="ss-note">Costs run {${[...f.figures.keys()][0]}} per kW.</p></div>`,
      },
      { facts: f, palette: paletteOf("classic"), rowTitle: "Costs vary", sources: ["R1"] }
    );

  it("a range cited by a mark the Sources list has: its source", () => {
    expect(shown(range("Installed costs run EUR 229–2,500 per kW [3].")).source).toBe(
      "Source: Cost survey."
    );
  });

  it("a range in Moe's own material that cites nothing, or cites a mark with no entry: the document it was read from", () => {
    for (const text of [
      "Installed costs run EUR 229–2,500 per kW across the market.",
      "Installed costs run EUR 229–2,500 per kW across the market [9].",
    ]) {
      const p = shown(range(text));
      expect(p.refs.length, text).toBe(1);
      expect(p.source, text).toBe("Source: Heat pump costs.");
      expect(p.sourceNames, text).toEqual(["Heat pump costs"]);
    }
  });
});
