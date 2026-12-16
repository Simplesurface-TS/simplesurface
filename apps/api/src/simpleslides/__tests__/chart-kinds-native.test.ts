/**
 * Every chart kind simpleslides draws is a native chart in the deck's .pptx (W1-C): its values open in the chart's
 * embedded workbook, no chart is a picture, and each kind's file draws what its page draws (the waterfall's base has no
 * fill; bar rows and lines are laid out as the page lays them out).
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  SIMPLESLIDES_CHART_KINDS,
  type ChartEl,
  type ChartXml,
} from "@simplesurface/shared/design";
import { chartWordsIn } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { buildPptx } from "../../slide-maker/pptx.js";
import { chartXmlOf, drawElements, withChartXml } from "../pptx-draw.js";
import { GALLERY, GALLERY_KIT, galleryDeck } from "./fixtures/chart-gallery.js";

const none = (async () => null) as unknown;
const htmlOnly: DeckPptxOptions = {
  layout: none as DeckPptxOptions["layout"],
  render: none as DeckPptxOptions["render"],
  measure: none as DeckPptxOptions["measure"],
};

/** Each kind's values as its workbook holds them, at the chart's scale (USD 4.2 billion is 4.2). */
const VALUES: Record<string, number[]> = {
  column: [4.2, 5.1, 6.3, 7],
  bar_ranked: [46, 27, 19, 8],
  stacked: [210, 280, 150, 170, 120, 160],
  line: [4.2, 5.1, 6.3, 7],
  donut: [46, 27, 19, 8],
  waterfall: [120, 35, 18, 22, 9, 142],
  scatter: [12, 20, 8, 30, 16, 14, 18, 9, 22, 11],
  area: [210, 200, 175, 160, 80, 90, 95, 105, 120, 150, 190, 240],
  combo: [4.2, 5.1, 6.3, 7, 9, 11, 12.5, 14],
};

async function charts() {
  const parts = unzipSync(
    new Uint8Array(await deckPptx(galleryDeck().deck, { ...htmlOnly, kit: GALLERY_KIT }))
  );
  const num = (name: string) => Number(/(\d+)\.\w+$/.exec(name)![1]);
  const xml = Object.keys(parts)
    .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
    .sort((a, b) => num(a) - num(b));
  return {
    parts,
    charts: xml.map((k) => {
      const chart = strFromU8(parts[k]!);
      const rels = strFromU8(parts[k.replace("charts/", "charts/_rels/") + ".rels"]!);
      const book = /Target="\.\.\/embeddings\/([^"]+\.xlsx)"/.exec(rels)![1]!;
      const sheet = strFromU8(
        unzipSync(parts[`ppt/embeddings/${book}`]!)["xl/worksheets/sheet1.xml"]!
      );
      const cells = [...sheet.matchAll(/<c [^>]*?(?:t="(\w+)")?[^>]*><v>([^<]*)<\/v><\/c>/g)]
        .filter((m) => m[1] !== "s")
        .map((m) => Number(m[2]));
      return { chart, cells };
    }),
  };
}

describe("the nine chart kinds in the .pptx (W1-C)", () => {
  it("the gallery has a page for every kind simpleslides draws", () => {
    expect(Object.keys(GALLERY).sort()).toEqual([...SIMPLESLIDES_CHART_KINDS].sort());
  });

  it("each chart is native, and its workbook holds its values", async () => {
    const { parts, charts: all } = await charts();
    const kinds = Object.keys(GALLERY);
    expect(all).toHaveLength(kinds.length);
    kinds.forEach((kind, i) => {
      const cells = all[i]!.cells.map((v) => Math.round(v * 1000) / 1000);
      for (const v of VALUES[kind]!) expect(cells, kind).toContain(v);
    });
    // No chart is a picture: the only pictures are none at all (the gallery places no photo or logo).
    expect(Object.keys(parts).filter((k) => /^ppt\/media\/./.test(k))).toEqual([]);
  });

  it("the waterfall's base series has no fill", async () => {
    const { charts: all } = await charts();
    const xml = all[Object.keys(GALLERY).indexOf("waterfall")]!.chart;
    const base = /<c:ser>[\s\S]*?<\/c:ser>/.exec(xml)![0];
    expect(base).toContain("<c:v>Base</c:v>");
    expect(base).toMatch(/<c:spPr>\s*<a:noFill\/>/);
  });

  it("a line's points sit at their years: a scatter with lines whose x column is the years", async () => {
    const { charts: all } = await charts();
    const xml = all[Object.keys(GALLERY).indexOf("line")]!.chart;
    expect(xml).toContain("<c:scatterChart>");
    const x = /<c:xVal>[\s\S]*?<\/c:xVal>/.exec(xml)![0];
    expect([...x.matchAll(/<c:v>([^<]*)<\/c:v>/g)].map((m) => Number(m[1]))).toEqual([
      2021, 2022, 2023, 2024,
    ]);
    // The axis is the page's: from zero (setting:slides.line_zero on).
    expect(xml).toMatch(/<c:valAx>[\s\S]*?<c:min val="0"\/>/);
  });

  it("the scatter's focus point is a series of its own, in the accent", async () => {
    const { charts: all } = await charts();
    const xml = all[Object.keys(GALLERY).indexOf("scatter")]!.chart;
    const series = [...xml.matchAll(/<c:ser>[\s\S]*?<\/c:ser>/g)].map((m) => m[0]);
    expect(series).toHaveLength(2);
    expect(series[1]).toContain("<c:v>Delta</c:v>");
  });

  it("the area is one stacked area chart, its points at the periods' middles as on the page", async () => {
    const { charts: all } = await charts();
    const xml = all[Object.keys(GALLERY).indexOf("area")]!.chart;
    expect(xml).toMatch(/<c:areaChart>\s*<c:grouping val="stacked"\/>/);
    expect([...xml.matchAll(/<c:ser>/g)]).toHaveLength(3);
    expect(xml).toContain('<c:crossBetween val="between"/>');
  });

  it("the combo is one chart: columns on the first value axis, the line on a second axis shown", async () => {
    const { charts: all } = await charts();
    const xml = all[Object.keys(GALLERY).indexOf("combo")]!.chart;
    expect(xml).toContain("<c:barChart>");
    expect(xml).toContain("<c:lineChart>");
    const valAx = [...xml.matchAll(/<c:valAx>[\s\S]*?<\/c:valAx>/g)].map((m) => m[0]);
    expect(valAx).toHaveLength(2);
    // Both value axes are drawn (not deleted), the second on the right with its own scale.
    for (const ax of valAx) expect(ax).toContain('<c:delete val="0"/>');
    expect(valAx[1]).toContain('<c:crosses val="max"/>');
    const line = /<c:lineChart>[\s\S]*?<\/c:lineChart>/.exec(xml)![0];
    expect(line).toContain("<c:v>Operating margin</c:v>");
    // The line reads against the second axes: the hidden second category axis and the shown second value axis.
    const idsOf = (x: string) => [...x.matchAll(/<c:axId val="(\d+)"\/>/g)].map((m) => m[1]!);
    const axis = (tag: string, id: string) =>
      [...xml.matchAll(new RegExp(`<c:${tag}>[\\s\\S]*?</c:${tag}>`, "g"))]
        .map((m) => m[0])
        .find((x) => idsOf(x)[0] === id)!;
    const bar = /<c:barChart>[\s\S]*?<\/c:barChart>/.exec(xml)![0];
    const [barCat, barVal] = idsOf(bar);
    const [lineCat, lineVal] = idsOf(line);
    expect(axis("catAx", barCat!)).toContain('<c:delete val="0"/>');
    expect(axis("valAx", barVal!)).toBe(valAx[0]);
    expect(axis("catAx", lineCat!)).toContain('<c:delete val="1"/>');
    expect(axis("valAx", lineVal!)).toBe(valAx[1]);
    // Each value axis is the page's: its ends and its step are the ticks the page prints on that side.
    const page = galleryDeck().deck.slides[Object.keys(GALLERY).indexOf("combo") + 1]!.html;
    const words = chartWordsIn(page).split("|");
    const at0 = words.flatMap((w, i) => (w === "0" ? [i] : []));
    const ticks = (from: number, to: number) => words.slice(from, to).map(Number);
    const sides = [
      ticks(at0[0]!, at0[1]!),
      ticks(
        at0[1]!,
        words.findIndex((w) => /^20\d\d$/.test(w))
      ),
    ];
    valAx.forEach((ax, i) => {
      const t = sides[i]!;
      const num = (tag: string) => Number(new RegExp(`<c:${tag} val="([^"]+)"`).exec(ax)![1]);
      expect(num("min"), `axis ${i}`).toBe(t[0]);
      expect(num("max"), `axis ${i}`).toBe(t.at(-1));
      expect(num("majorUnit"), `axis ${i}`).toBe(t[1]! - t[0]!);
    });
  });

  it("walk 5 Dec (N-B2): a column's values sit past each bar's end, in every label set the file names", async () => {
    const { charts: all, parts } = await charts();
    const column = all[Object.keys(GALLERY).indexOf("column")]!.chart;
    const sets = column.match(/<c:dLbls>[\s\S]*?<\/c:dLbls>/g)!;
    // The series' labels and the chart's: both shown, both past the end (PptxGenJS drops outEnd on a clustered bar).
    expect(sets.length).toBeGreaterThanOrEqual(2);
    for (const set of sets) {
      expect(set).toContain('<c:showVal val="1"/>');
      expect(set).toContain('<c:dLblPos val="outEnd"/>');
    }
    // A chart that shows no values, or places them itself, is as it was.
    const bars = all[Object.keys(GALLERY).indexOf("bar_ranked")]!.chart;
    expect(bars).not.toContain("<c:dLblPos ");
    // The frame keeps PptxGenJS's own name once the part is finished.
    const slides = Object.keys(parts).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    for (const k of slides) expect(strFromU8(parts[k]!)).not.toContain('name="ss-chart ');
  });

  it("the old builder's files are as they were: no label place set, no named frame", async () => {
    const file = await buildPptx(
      [
        {
          layout: {
            paper: "#FFFFFF",
            elements: [
              {
                kind: "chart",
                box: { x: 40, y: 40, w: 400, h: 240 },
                plot: { x: 40, y: 60, w: 400, h: 200 },
                spec: {
                  type: "bar",
                  data: [{ name: "Revenue", labels: ["2023", "2024"], values: [6.3, 7] }],
                  options: {
                    barDir: "col",
                    barGrouping: "clustered",
                    showValue: true,
                    dataLabelPosition: "outEnd",
                  },
                },
                marks: [],
              },
            ],
          } as never,
        },
      ],
      { title: "Old" }
    );
    const parts = unzipSync(new Uint8Array(file));
    const chart = Object.keys(parts).find((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))!;
    expect(strFromU8(parts[chart]!)).not.toContain("<c:dLblPos ");
    expect(strFromU8(parts["ppt/slides/slide1.xml"]!)).not.toContain("ss-chart");
  });
});

describe("walk 5 Dec (N-B2): the label place set on the written chart part", () => {
  const lbls = (pos = "") =>
    `<c:dLbls>\n  <c:numFmt formatCode="General" sourceLinked="0"/>\n  <c:txPr/>${pos}\n  <c:showLegendKey val="0"/>\n  <c:showVal val="1"/>\n</c:dLbls>`;
  const bar = (pos = "") =>
    `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser>${lbls(pos)}</c:ser>${lbls(pos)}</c:barChart>`;
  const line = `<c:lineChart><c:ser>${lbls()}</c:ser>${lbls()}</c:lineChart>`;

  it("goes on each label set of a bar chart, before showLegendKey, as the schema orders it", () => {
    const out = withChartXml(`<c:plotArea>${bar()}</c:plotArea>`, { labelPos: "outEnd" });
    expect(out.match(/<c:dLblPos val="outEnd"\/>\n {2}<c:showLegendKey /g)).toHaveLength(2);
  });

  it("never on a line's labels, nor where a place is already set", () => {
    const set = `\n  <c:dLblPos val="inEnd"/>`;
    const out = withChartXml(`<c:plotArea>${bar(set)}${line}</c:plotArea>`, { labelPos: "outEnd" });
    expect(out).not.toContain("outEnd");
    expect(out.match(/<c:dLblPos val="inEnd"\/>/g)).toHaveLength(2);
  });

  it("not asked for, the part is as written", () => {
    const xml = `<c:plotArea>${bar()}</c:plotArea>`;
    expect(withChartXml(xml, {})).toBe(xml);
  });
});

describe("walk 5 Dec (N-B2): which charts ask for the label place", () => {
  /** The frame name each chart is drawn with (its ChartXml), on a slide that only records addChart. */
  const asked = (spec: ChartEl["spec"], opts: { chartXml?: true } = { chartXml: true }) => {
    const names: (ChartXml | null)[] = [];
    const slide = {
      // One kind: (type, data, options); two kinds: (groups, options). The options come last.
      addChart: (...a: unknown[]) => {
        const o = a.at(-1) as { objectName?: string } | undefined;
        names.push(o?.objectName ? chartXmlOf(o.objectName) : null);
      },
    } as unknown as Parameters<typeof drawElements>[0];
    const box = { x: 0, y: 0, w: 100, h: 60 };
    drawElements(slide, [{ kind: "chart", box, plot: box, spec, marks: [] }], "Arial", opts);
    return names[0];
  };
  const columns = {
    type: "bar" as const,
    data: [{ name: "Share", labels: ["A", "B", "C"], values: [28, 65, 48] }],
    options: { barDir: "col", showValue: true, dataLabelPosition: "outEnd" },
  };

  it("a clustered column with its values past the end, on a file that is finished", () => {
    expect(asked(columns)?.labelPos).toBe("outEnd");
    expect(asked({ ...columns, options: { ...columns.options, barGrouping: "stacked" } })).toBe(
      null
    );
    expect(asked({ ...columns, options: { ...columns.options, dataLabelPosition: "inEnd" } })).toBe(
      null
    );
    // The old builder's files are never finished: no place asked.
    expect(asked(columns, {})).toBe(null);
  });

  it("never a chart of two kinds: each group's own place is written as given", () => {
    const combo = {
      ...columns,
      groups: [
        { type: "bar" as const, data: columns.data, options: { barGrouping: "stacked" } },
        { type: "line" as const, data: columns.data, options: { secondaryValAxis: true } },
      ],
    };
    expect(asked(combo)).toBe(null);
  });
});

describe("review-1383: a doughnut's legend beside its ring, as the page draws it", () => {
  const legendOf = (chart: string) => /<c:legend>[\s\S]*?<\/c:legend>/.exec(chart)?.[0] ?? "";
  const at = (legend: string, k: "x" | "y") =>
    Number(new RegExp(`<c:${k} val="([\\d.]+)"/>`).exec(legend)?.[1]);

  it("the file's doughnut sets its legend's corner: past the ring, its rows level with the ring", async () => {
    const { charts: all, parts } = await charts();
    const donut = all[Object.keys(GALLERY).indexOf("donut")]!.chart;
    const legend = legendOf(donut);
    expect(legend).toMatch(
      /^<c:legend>\s*<c:legendPos val="r"\/><c:layout><c:manualLayout><c:xMode val="edge"\/><c:yMode val="edge"\/>/
    );
    // The ring is a square at the box's left (charts.ts donut), so the legend starts past it and runs to the edge.
    const plot =
      /<c:plotArea>\s*<c:layout>[\s\S]*?<c:x val="([\d.]+)"\s*\/>[\s\S]*?<c:w val="([\d.]+)"\s*\/>/.exec(
        donut
      )!;
    const ringEnd = Number(plot[1]) + Number(plot[2]);
    expect(at(legend, "x")).toBeGreaterThan(ringEnd);
    expect(at(legend, "x")).toBeLessThan(1);
    expect(at(legend, "y")).toBeGreaterThan(0);
    // No size: the editor sizes it, so its entries stay one column.
    expect(legend).not.toMatch(/<c:[wh] val=/);
    // Every other chart's legend is placed by the editor, as before.
    for (const [i, c] of all.entries())
      if (i !== Object.keys(GALLERY).indexOf("donut"))
        expect(legendOf(c.chart)).not.toContain("<c:manualLayout>");
    // The frame keeps PptxGenJS's own name once the part is finished.
    const slides = Object.keys(parts).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    for (const k of slides) expect(strFromU8(parts[k]!)).not.toContain('name="ss-chart ');
  });

  it("the written part: the corner goes right after the legend's place, as the schema orders it", () => {
    const xml = `<c:legend>\n<c:legendPos val="r"/><c:overlay val="0"/></c:legend>`;
    expect(withChartXml(xml, { legend: { x: 0.5, y: 0.1 } })).toBe(
      `<c:legend>\n<c:legendPos val="r"/><c:layout><c:manualLayout><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.5"/><c:y val="0.1"/></c:manualLayout></c:layout><c:overlay val="0"/></c:legend>`
    );
    expect(withChartXml(xml, {})).toBe(xml);
  });

  it("only a doughnut with a right-hand legend asks, and only on a file that is finished", () => {
    const names: (ChartXml | null)[] = [];
    const slide = {
      addChart: (...a: unknown[]) => {
        const o = a.at(-1) as { objectName?: string } | undefined;
        names.push(o?.objectName ? chartXmlOf(o.objectName) : null);
      },
    } as unknown as Parameters<typeof drawElements>[0];
    const box = { x: 100, y: 50, w: 400, h: 200 };
    const plot = { x: 100, y: 60, w: 180, h: 180 };
    const spec = (type: ChartEl["spec"]["type"], options: Record<string, unknown>) => ({
      type,
      data: [{ name: "Share", labels: ["A", "B"], values: [60, 40] }],
      options,
    });
    const draw = (s: ChartEl["spec"], opts: { chartXml?: true } = { chartXml: true }) => {
      drawElements(slide, [{ kind: "chart", box, plot, spec: s, marks: [] }], "Arial", opts);
      return names.at(-1);
    };
    const ring = spec("doughnut", { showLegend: true, legendPos: "r", legendFontSize: 10 });
    // 16pt past the ring's right edge (280); two 15pt rows centred on the ring's middle (150): top at 135.
    expect(draw(ring)?.legend).toEqual({ x: 196 / 400, y: 85 / 200 });
    // Rows taller than the ring start at its top.
    const many = {
      ...ring,
      data: [{ ...ring.data[0]!, labels: Array(20).fill("A"), values: Array(20).fill(5) }],
    };
    expect(draw(many)?.legend?.y).toBe(10 / 200);
    expect(draw(ring, {})).toBe(null);
    expect(draw(spec("doughnut", { showLegend: true, legendPos: "b" }))).toBe(null);
    expect(draw(spec("doughnut", { showLegend: false, legendPos: "r" }))).toBe(null);
    expect(draw(spec("bar", { showLegend: true, legendPos: "r" }))).toBe(null);
  });
});
