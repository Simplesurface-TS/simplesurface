/**
 * The stacked area and the combo (W1-C PR 2) at their edges: a line below zero, a flat or empty line, two column series,
 * a column below zero. Each draws with finite numbers only, the page and the native chart on the same scales.
 */
import { describe, expect, it } from "vitest";
import {
  drawBlock,
  Frame,
  type BlockData,
  type ChartEl,
  type Resolved,
} from "@simplesurface/shared/design";
import { paletteOf } from "../../slide-maker/theme.js";
import { chartWordsIn, type SlideKit } from "../deck.js";
import { signFailures } from "../signs.js";
import { chartDeck, GALLERY, galleryDeck, type ChartPage } from "./fixtures/chart-gallery.js";

const v = (value: number, percent = false) =>
  ({
    kind: "ref",
    text: `${value}${percent ? "%" : ""}`,
    value,
    measure: { currency: percent ? null : "USD", percent, scale: null, unit: null },
    period: null,
    check: false,
    rate: false,
    decimals: (String(value).split(".")[1] ?? "").length,
    key: null,
    refs: [],
    prefix: "",
    suffix: "",
  }) as unknown as Resolved;

const labels = ["2021", "2022", "2023", "2024"];
const combo = (bars: number[][], line: (number | null)[]) =>
  ({
    type: "combo",
    title: "Revenue and margin",
    labels,
    bars: bars.map((b, i) => ({ name: `Series ${i + 1}`, values: b.map((x) => v(x)) })),
    line: { name: "Margin", values: line.map((x) => (x === null ? null : v(x, true))) },
  }) as unknown as BlockData;

function draw(d: BlockData) {
  const f = new Frame(paletteOf("classic"), false);
  drawBlock(f, d, { x: 0, y: 0, w: 640, h: 300 }, "full");
  const chart = f.els.find((e): e is ChartEl => e.kind === "chart")!;
  return { f, chart };
}

type Axis = { valAxisMinVal: number; valAxisMaxVal: number; valAxisMajorUnit: number };
const axesOf = (c: ChartEl) => (c.spec.options as { valAxes: Axis[] }).valAxes;

describe("combo: columns and a line on a second axis", () => {
  it("a line below zero sits inside its axis, which has as many steps as the columns'", () => {
    const { f, chart } = draw(combo([[4.2, 5.1, 6.3, 7]], [-1, 3, 9, 6]));
    const [left, right] = axesOf(chart);
    expect(right!.valAxisMinVal).toBeLessThanOrEqual(-1);
    expect(right!.valAxisMaxVal).toBeGreaterThanOrEqual(9);
    const steps = (a: Axis) => Math.round((a.valAxisMaxVal - a.valAxisMinVal) / a.valAxisMajorUnit);
    expect(steps(right!)).toBe(steps(left!));
    expect(JSON.stringify(f.els)).not.toMatch(/NaN|Infinity/);
  });

  it("a flat line below zero, or a line with no values, still has an axis of finite span", () => {
    for (const line of [
      [-2, -2, -2, -2],
      [null, null, null, null],
      [5, 5, 5, 5],
    ]) {
      const { f, chart } = draw(combo([[4, 5, 6, 7]], line));
      const right = axesOf(chart)[1]!;
      expect(right.valAxisMaxVal).toBeGreaterThan(right.valAxisMinVal);
      expect(JSON.stringify(f.els)).not.toMatch(/NaN|Infinity/);
    }
  });

  it("two column series are as wide on the page as PowerPoint draws them", () => {
    const { chart } = draw(
      combo(
        [
          [4, 5, 6, 7],
          [3, 4, 5, 6],
        ],
        [9, 11, 12, 14]
      )
    );
    const gap = (chart.spec.groups![0]!.options as { barGapWidthPct: number }).barGapWidthPct;
    const slot = chart.plot.w / labels.length;
    const bars = chart.marks.filter((m) => m.kind === "rect" && m.box.h > 8);
    expect(bars).toHaveLength(8);
    for (const b of bars)
      expect(b.kind === "rect" && b.box.w).toBeCloseTo(slot / (2 + gap / 100), 0);
  });

  it("a column below zero is not drawn: a combo's columns stand on zero", () => {
    const d = combo([[4, -1, 6, 7]], [9, 11, 12, 14]);
    expect(signFailures(d, () => false).map((s) => s.key)).toEqual(["sign_combo"]);
    // The line may go below zero: its axis is its own.
    expect(signFailures(combo([[4, 5, 6, 7]], [-1, 2, 3, 4]), () => false)).toEqual([]);
  });
});

describe("stacked area", () => {
  it("is stacked from zero, its axis above the tallest total, a part below zero not drawn", () => {
    const area = (rows: number[][]) =>
      ({
        type: "area",
        title: "Revenue by line",
        labels,
        series: rows.map((r, i) => ({ name: `Part ${i + 1}`, values: r.map((x) => v(x)) })),
      }) as unknown as BlockData;
    const { chart } = draw(
      area([
        [210, 200, 175, 160],
        [80, 90, 95, 105],
        [120, 150, 190, 240],
      ])
    );
    const o = chart.spec.options as Axis & { barGrouping: string };
    expect(chart.spec.type).toBe("area");
    expect(o.barGrouping).toBe("stacked");
    expect(o.valAxisMinVal).toBe(0);
    expect(o.valAxisMaxVal).toBeGreaterThanOrEqual(505);
    expect(signFailures(area([[1, -2, 3, 4]]), () => false).map((s) => s.key)).toEqual([
      "sign_stacked",
    ]);
  });
});

describe("combo: each measure on its own axis, in its own unit (review-1384)", () => {
  const KIT: SlideKit = {
    v: 1,
    input: {
      title: "Combo measures",
      sources: [
        {
          id: "S1",
          title: "Northwind annual report",
          url: "https://example.com/n",
          text:
            "Revenue was USD 4.2 billion in 2021, USD 5.1 billion in 2022, USD 6.3 billion in 2023 and USD 7.0 billion in 2024. " +
            "Profit was USD 310 million in 2021, USD 450 million in 2022, USD 620 million in 2023 and USD 880 million in 2024. " +
            "Customers numbered 120,000 in 2021, 190,000 in 2022, 300,000 in 2023 and 410,000 in 2024.",
        },
        {
          id: "S3",
          title: "Capacity additions",
          url: "https://example.com/c",
          text:
            "Solar added 150 GW in 2021, 180 GW in 2022, 210 GW in 2023 and 280 GW in 2024. " +
            "Battery packs cost USD 300/kWh in 2021, USD 280/kWh in 2022, USD 260/kWh in 2023 and USD 240/kWh in 2024.",
        },
      ],
    },
    look: "classic",
    reader: "the board",
  };
  const p = (r: string) => ({ ref: `{${r}}` });
  const revenue = ["USD 4.2 billion", "USD 5.1 billion", "USD 6.3 billion", "USD 7.0 billion"];
  const page = (title: string, line: { name: string; values: string[] }, sources = ["S1"]) => ({
    sources,
    title,
    chart: {
      type: "combo",
      title,
      labels,
      bars: [{ name: "Revenue", values: revenue.map(p) }],
      line: { name: line.name, values: line.values.map(p) },
    },
  });
  const PAGES: Record<string, ChartPage> = {
    profit: page("Revenue and profit", {
      name: "Profit",
      values: ["USD 310 million", "USD 450 million", "USD 620 million", "USD 880 million"],
    }),
    solar: page(
      "Revenue and solar added",
      { name: "Solar added", values: ["150", "180", "210", "280"] },
      ["S1", "S3"]
    ),
    customers: page("Revenue and customers", {
      name: "Installed base",
      values: ["120,000", "190,000", "300,000", "410,000"],
    }),
  };
  const later = revenue.slice(1);
  PAGES.growth = {
    sources: ["S1"],
    title: "Revenue and its growth",
    chart: {
      type: "combo",
      title: "Revenue and its growth",
      labels: labels.slice(1),
      bars: [{ name: "Revenue", values: later.map(p) }],
      line: {
        name: "Revenue growth",
        values: later.map((r, i) => ({ calc: "growth", of: [`{${revenue[i]!}}`, `{${r}}`] })),
      },
    },
  };
  PAGES.price = page(
    "Revenue and pack prices",
    { name: "Pack price", values: ["USD 300", "USD 280", "USD 260", "USD 240"] },
    ["S1", "S3"]
  );
  const built = () => chartDeck(KIT, PAGES);
  const at = (name: string) =>
    `s_${String(Object.keys(PAGES).indexOf(name) + 10).padStart(8, "0")}`;
  const failures = (r: ReturnType<typeof built>, name: string) =>
    r.checked.get(at(name))?.failures ?? [];
  const words = (r: ReturnType<typeof built>, name: string) =>
    chartWordsIn(r.deck.slides.find((s) => s.id === at(name))!.html).split("|");

  it("revenue in USD billion and profit in USD million: refused, drawn as columns with two series", () => {
    const r = built();
    const one = failures(r, "profit").find((f) =>
      /draw them as columns with two series/.test(f.text)
    );
    expect(one?.text).toContain('the line "Profit" is in USD');
    expect(one?.soft).toBeUndefined();
    expect(r.deck.slides.find((s) => s.id === at("profit"))!.html).not.toContain("<svg");
  });

  it("a line in GW: its axis says GW, and the writer hears it is no rate", () => {
    const r = built();
    const w = words(r, "solar");
    expect(w).toContain("USD billion");
    expect(w).toContain("GW");
    const rate = failures(r, "solar").find((f) => /is not a rate or share/.test(f.text));
    expect(rate?.soft).toBe("check");
  });

  it("a growth worked out from the columns' own amounts is a rate: drawn, with no check", () => {
    const r = built();
    expect(failures(r, "growth")).toEqual([]);
    expect(r.deck.slides.find((s) => s.id === at("growth"))!.html).toContain("<svg");
  });

  it("a price per kWh beside revenue in USD is another measure: drawn, and heard of as no rate", () => {
    const r = built();
    const f = failures(r, "price");
    expect(f.some((x) => /columns with two series/.test(x.text))).toBe(false);
    expect(f.find((x) => /is not a rate or share/.test(x.text))?.soft).toBe("check");
    expect(r.deck.slides.find((s) => s.id === at("price"))!.html).toContain("<svg");
  });

  it("a line of plain counts whose name says not what it counts: the writer hears of it, per measure", () => {
    const hint = failures(built(), "customers").find((f) => f.soft === "hint");
    expect(hint?.text).toContain('code has no unit to print under "Installed base"');
  });

  it("the gallery's margin line draws, with no check about it", () => {
    const r = galleryDeck();
    const id = `s_${String(Object.keys(GALLERY).indexOf("combo") + 10).padStart(8, "0")}`;
    expect(r.checked.get(id)?.failures ?? []).toEqual([]);
  });
});
