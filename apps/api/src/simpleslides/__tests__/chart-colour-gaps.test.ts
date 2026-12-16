/**
 * colour-gaps (before the first live batch):
 * 1. On a dark page, a chart's series 2 on reach 3:1 on the dark ground in every Style: they are the palette's
 *    `darkSeries` (assemble.ts darkPalette), on screen and in the PPTX's native chart alike. Before it the dark page drew
 *    the light series there (Ledger's second series was its own ink on the ink, 1.00:1; Charter's fifth 2.66).
 * 2. On a light page, Classic's and Editorial's series under 3:1 on the white are darkened, hue kept; nothing else moves.
 * 3. A bubble chart's point names reach the PPTX in the chart's label colour (PptxGenJS writes no bubble point labels).
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideLookSchema, type SlideLookRecord } from "@simplesurface/shared";
import { themeOnto } from "@simplesurface/shared/design";
import "../../moe-content/all-sites.js";
import { lookPalette, paletteOf } from "../../slide-maker/theme.js";
import { tokensOf } from "../frame.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { withChartXml } from "../pptx-draw.js";
import { lookRecord } from "../bench/looks.js";
import { chartDeck, GALLERY, GALLERY_KIT, type ChartPage } from "./fixtures/chart-gallery.js";

const STYLES = ["classic", "editorial", "atlas", "noir", "cobalt", "ledger", "charter"] as const;
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** The series a chart on the Style's dark ground draws, in order (darkPalette's). */
function darkSeriesOf(id: string): string[] {
  const p = paletteOf(id);
  const dark = p.darkSeries ?? [];
  return [tokensOf(p).darkSeriesLead, ...dark, ...p.series.slice(1 + dark.length)];
}

const p = (r: string) => ({ ref: `{${r}}` });
/** S3's figures, used again: a chart's figures must be its sources'. */
const S3 = ["210", "280", "150", "170", "120", "160"];
/** A stacked chart of six series on the dark page: every series colour the Style has drawn at once. */
const SIX: ChartPage = {
  sources: ["S3"],
  title: "Six sources made up the capacity added",
  dark: true,
  chart: {
    type: "stacked",
    title: "Capacity added",
    labels: ["2023", "2024"],
    series: ["Solar", "Wind", "Storage", "Hydro", "Gas", "Other"].map((name, i) => ({
      name,
      values: [p(S3[i]!), p(S3[(i + 1) % 6]!)],
    })),
  },
};

/** A bubble chart: the gallery's scatter with a size per point (S4's spending figures). */
const BUBBLE: ChartPage = {
  ...GALLERY.scatter!,
  chart: {
    ...GALLERY.scatter!.chart,
    items: (GALLERY.scatter!.chart.items as Record<string, unknown>[]).map((it, i) => ({
      ...it,
      size: p(`USD ${[20, 12, 30, 8, 16][i]} million`),
    })),
  },
};

async function chartParts(look: string, pages: Record<string, ChartPage>) {
  const kit = { ...GALLERY_KIT, look };
  const { deck } = chartDeck(kit, pages);
  const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit })));
  const charts = Object.keys(parts)
    .filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
    .map((n) => strFromU8(parts[n]!));
  return { deck, charts };
}

describe("dark pages: series 2 on reach 3:1 on the dark ground in every Style (item 1)", () => {
  it.each(STYLES)("%s: every dark series at least 3:1 on both ends of the dark ground", (id) => {
    const t = tokensOf(paletteOf(id));
    const series = darkSeriesOf(id);
    expect(series.length).toBeGreaterThanOrEqual(6);
    for (const c of series)
      for (const g of [t.darkGround, t.darkGroundTo])
        expect(contrast(c, g), `${id} ${c} on ${g}`).toBeGreaterThanOrEqual(3);
    // Every series past the lead is the Style's own dark series: none falls back to a light one.
    expect(paletteOf(id).darkSeries).toHaveLength(paletteOf(id).series.length - 1);
  });

  it("Ledger keeps its rust and orange apart on the ink: no orange beside the orange lead", () => {
    const [lead, second, third] = darkSeriesOf("ledger");
    expect(lead).toBe("#FF5A1F");
    for (const c of [second!, third!]) expect(["#E0531A", "#C2410C", "#FF5A1F"]).not.toContain(c);
  });

  it("Charter's fifth series on the burgundy is at least 3:1 (was #B07085, 2.66)", () => {
    const fifth = darkSeriesOf("charter")[4]!;
    expect(fifth).not.toBe("#B07085");
    expect(contrast(fifth, "#7A1E36")).toBeGreaterThanOrEqual(3);
  });

  it.each(STYLES)(
    "%s: the screen and the PPTX's native chart draw the same dark series",
    async (id) => {
      const { deck, charts } = await chartParts(id, { six: SIX });
      const want = darkSeriesOf(id).slice(0, 6);
      const html = deck.slides[1]!.html.toUpperCase();
      expect(charts).toHaveLength(1);
      const fills = [...charts[0]!.matchAll(/<c:ser>[\s\S]*?<a:srgbClr val="([0-9A-F]{6})"/g)].map(
        (m) => `#${m[1]}`
      );
      expect(fills).toEqual(want.map((c) => c.toUpperCase()));
      for (const c of want.slice(1)) expect(html, `${id} screen draws ${c}`).toContain(c);
    },
    60_000
  );

  it("a look without its own dark series never takes classic's (a template's dark charts draw as before)", () => {
    const rec: SlideLookRecord = {
      ...lookRecord("editorial")!,
      palette: { ...lookRecord("editorial")!.palette, darkSeries: undefined },
    };
    expect(paletteOf("classic").darkSeries).toBeDefined();
    expect(lookPalette(rec).darkSeries).toBeUndefined();
  });

  it("the record takes a list of colours, and no other shape", () => {
    const rec = lookRecord("atlas")!;
    expect(SlideLookSchema.safeParse(rec).success).toBe(true);
    for (const darkSeries of [[], ["red"], "#FFFFFF"])
      expect(
        SlideLookSchema.safeParse({ ...rec, palette: { ...rec.palette, darkSeries } }).success
      ).toBe(false);
  });
});

describe("light pages: Classic's and Editorial's series under 3:1 on white are darkened, hue kept (item 2)", () => {
  it("Classic: only the third series moved (#E3A53F 2.16 -> #C6861D)", () => {
    expect(paletteOf("classic").series).toEqual([
      "#1F9A90",
      "#2A5B9A",
      "#C6861D",
      "#8A63B0",
      "#D46A55",
      "#7E8A99",
    ]);
    expect(lookRecord("classic")!.palette.series).toEqual(paletteOf("classic").series);
  });

  it("Editorial: only the second series moved (#C9A83A 2.30 -> #A1862C)", () => {
    expect(paletteOf("editorial").series).toEqual([
      "#1F221E",
      "#A1862C",
      "#7C8B74",
      "#A9432C",
      "#8C8577",
      "#4E6A7A",
    ]);
  });

  it.each(["classic", "editorial"])(
    "%s: every series at least 3:1 on the white and on its own ground",
    (id) => {
      const p = paletteOf(id);
      const ground = tokensOf(p).ground;
      for (const c of p.series)
        for (const g of ["#FFFFFF", ground])
          expect(contrast(c, g), `${id} ${c} on ${g}`).toBeGreaterThanOrEqual(3);
    }
  );
});

describe("a bubble chart's point names reach the PPTX in the chart's label colour (item 3)", () => {
  it.each(["classic", "noir", "charter"])(
    "%s: every bubble named, on the light page and the dark page",
    async (id) => {
      const { charts } = await chartParts(id, {
        bubble: BUBBLE,
        dark: { ...BUBBLE, dark: true },
      });
      expect(charts).toHaveLength(2);
      const own = charts.map((xml) => {
        expect(xml).toContain("<c:bubbleChart>");
        const colour = /<c:dLbls>[\s\S]*?<c:txPr>[\s\S]*?<a:srgbClr val="([0-9A-F]{6})"/.exec(
          xml.slice(xml.lastIndexOf("</c:ser>"))
        )![1]!;
        const labels = [...xml.matchAll(/<c:dLbl>[\s\S]*?<\/c:dLbl>/g)].map((m) => m[0]);
        const names = labels.map((l) => /<a:t>([^<]*)<\/a:t>/.exec(l)?.[1]).sort();
        expect(names).toEqual(["Alpha", "Beta", "Delta", "Epsilon", "Gamma"]);
        for (const l of labels)
          expect(l).toContain(`<a:solidFill><a:srgbClr val="${colour}"/></a:solidFill>`);
        return colour;
      });
      // Each ground's own label ink, as the page draws the names.
      expect(own[0]).not.toBe(own[1]);
    },
    60_000
  );

  it("names are escaped, unnamed points get no label, and a part with no label text is left alone", () => {
    const group =
      '<c:bubbleChart><c:ser><c:idx val="0"/><c:xVal>X</c:xVal></c:ser><c:ser><c:idx val="1"/><c:xVal>X</c:xVal></c:ser>' +
      '<c:dLbls><c:txPr><a:p><a:pPr><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="1A2233"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr><c:dLblPos val="r"/></c:dLbls></c:bubbleChart>';
    const out = withChartXml(group, {
      bubbleNames: [
        ["A&B", ""],
        ["", "C<D"],
      ],
    });
    expect(out.match(/<c:dLbl>/g)).toHaveLength(2);
    expect(out).toContain('<c:dLbl><c:idx val="0"/>');
    expect(out).toContain('<c:dLbl><c:idx val="1"/>');
    expect(out).toContain("<a:t>A&amp;B</a:t>");
    expect(out).toContain("<a:t>C&lt;D</a:t>");
    expect(out.match(/<c:dLblPos val="r"\/>/g)).toHaveLength(3);
    // Each series' labels before its x values, where the schema puts them.
    expect(out.match(/<\/c:dLbls><c:xVal>/g)).toHaveLength(2);
    expect(withChartXml(group, { bubbleNames: [["", ""]] })).toBe(group);
    const bare = group.replace(/<c:txPr>[\s\S]*<\/c:txPr>/, "");
    expect(withChartXml(bare, { bubbleNames: [["A"]] })).toBe(bare);
  });
});

describe("a palette without its own dark series never takes classic's (self-review of colour-gaps)", () => {
  it("a template-reader palette laid onto classic draws its own series on the dark ground", () => {
    const lab = { ...paletteOf("classic"), series: ["#123456", "#654321", "#0F0F0F"] };
    delete (lab as { darkSeries?: unknown }).darkSeries;
    expect(paletteOf("classic", lab).darkSeries).toBeUndefined();
    expect(themeOnto(paletteOf("classic"), { accent: "#FF0000" }).darkSeries).toBeUndefined();
    expect(themeOnto(paletteOf("classic"), { darkSeries: ["#FFFFFF"] }).darkSeries).toEqual([
      "#FFFFFF",
    ]);
  });
});
