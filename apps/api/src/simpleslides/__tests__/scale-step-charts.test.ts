/**
 * A chart's endpoints a million times too small (26 Nov, GTM deck "UAE production vs exports after the OPEC exit",
 * slide 3). The source's table wrote "3.47" and "3.31" under "(mn b/d)" columns, and "~3.3" and "around 4.4" beside
 * them; the figure reader read the plain cells in the column's millions and the approximate ones as plain units, so the
 * line charts drew February 3.47 → October 0.0000044 and February 0.0000033 → October 3.31, in the page's SVG labels and
 * in the .pptx's native chart data alike, reversing the slide's story. No model call anywhere here.
 *
 *   root     an approximate table cell is read in its column's measure (shared figures/extract.ts inColumnMeasure)
 *   verify   a chart whose values a scale step alone sets ≥1000× apart is drawn as written, never silently (scaleStep)
 *   stored   a ledger read before the fix is repaired in place; a deck drawn before it is drawn again on its next
 *            open, share or export (deck.ts withChartsRedrawn)
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { DrawnPage, SimpleDeck, SimpleEnvelope } from "@simplesurface/shared";
import { extractFigures, type SourceFigures } from "@simplesurface/shared/figures";
import { readFacts, type Facts, type FactsInput } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage } from "../assemble.js";
import {
  chartWordsIn,
  kitBytes,
  rebuildDeck,
  withChartsRedrawn,
  writtenDeck,
  type SlideKit,
} from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";

const TITLE = "UAE production vs exports after the OPEC exit";
const TABLE =
  "UAE crude output rose after the OPEC exit, while exports held flat [1].\n\n" +
  "| Month | Crude production (mn b/d) | Crude + condensate exports (mn b/d) | Sources |\n" +
  "| --- | --- | --- | --- |\n" +
  "| February | 3.47 | ~3.3 | [2, 4] |\n" +
  "| October | around 4.4 | 3.31 | [1, 4] |\n";

const input = (text = TABLE, figures?: SourceFigures): FactsInput => ({
  title: TITLE,
  sources: [
    { id: "P3", title: "UAE oil", publisher: "Energy desk", text, ...(figures ? { figures } : {}) },
  ],
  citations: [
    { n: 1, title: "OPEC monthly report" },
    { n: 2, title: "IEA oil market report" },
    { n: 4, title: "Kpler exports" },
  ],
});

/** The ref of the figure written so ("3.47", "3.3"). */
const refOf = (f: Facts, written: string) => {
  const hit = [...f.figures.values()].find((x) => x.written === written);
  if (!hit) throw new Error(`no figure ${written}`);
  return hit.key;
};

/** Slide 3's reply: a line for production, a line for exports, the figures in words beside them. */
function slide3(f: Facts): SimpleEnvelope {
  const [n1, n2, n9, n10] = ["3.47", "3.3", "4.4", "3.31"].map((w) => refOf(f, w));
  const line = (id: string, title: string, feb: string, oct: string) => ({
    id,
    type: "line",
    title,
    w: 420,
    h: 300,
    series: [
      {
        name: title,
        points: [
          { label: "February", value: { ref: feb } },
          { label: "October", value: { ref: oct } },
        ],
      },
    ],
  });
  return {
    title: "UAE output rose a million barrels a day while exports stayed flat",
    label: "Production vs exports",
    html:
      `<p>Production rose from {${n1}} in February to {${n9}} in October; exports went from {${n2}} to {${n10}}.</p>` +
      `<div data-chart="c1" style="height:300px"></div><div data-chart="c2" style="height:300px"></div>`,
    charts: [
      line("c1", "Crude production", n1!, n9!),
      line("c2", "Crude + condensate exports", n2!, n10!),
    ],
  } as unknown as SimpleEnvelope;
}

const kitOf = (i: FactsInput): SlideKit => ({ v: 1, input: i, look: "classic", reader: null });

function deckOf(kit: SlideKit): { deck: SimpleDeck; page: string } {
  const f = readFacts(kit.input, kit.look);
  const env = slide3(f);
  const w = writtenDeck({
    title: TITLE,
    theme: "classic",
    kitSha: kitBytes(kit).sha,
    cover: {
      id: "s_cover000",
      form: { sentence: "Output rose; exports did not.", date: "26 November 2026" },
    },
    pages: [
      { id: "s_00000003", env, row: { title: env.title, settled: env.title, sources: ["P3"] } },
    ],
  });
  return { deck: rebuildDeck(w, kit).deck, page: "s_00000003" };
}

/** The words each chart drawing on a page shows, chart by chart. */
const chartWords = (html: string) =>
  chartWordsIn(html)
    .split("\n")
    .map((c) => c.split("|"));

/** Every value a .pptx's charts hold (their caches, `<c:v>`), chart by chart. */
async function pptxChartValues(deck: SimpleDeck, kit: SlideKit): Promise<string[][]> {
  const blank: DrawnPage = {
    ground: "rgb(255, 255, 255)",
    groundGradient: null,
    cover: false,
    dark: false,
    items: [],
  };
  const layout = (async (d: SimpleDeck) =>
    d.slides.map(
      (s): DrawnPage =>
        s.charts.length
          ? {
              ...blank,
              items: s.charts.map((id, k) => ({
                k: "chart" as const,
                id,
                box: { x: 64 + k * 440, y: 180, w: 420, h: 300 },
              })),
            }
          : { ...blank, cover: !!s.cover }
    )) as unknown as DeckPptxOptions["layout"];
  const render = (async () => null) as unknown as DeckPptxOptions["render"];
  const bytes = await deckPptx(deck, { layout, render, kit });
  const parts = unzipSync(new Uint8Array(bytes));
  return Object.keys(parts)
    .filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k))
    .sort((a, z) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(z)![1]))
    .map((k) => {
      const xml = strFromU8(parts[k]!);
      // The values only (c:val, or a line's c:yVal), not the category names (c:cat) or a line's places (c:xVal).
      return [...xml.matchAll(/<c:(?:val|yVal)>([\s\S]*?)<\/c:(?:val|yVal)>/g)].flatMap((v) =>
        [...v[1]!.matchAll(/<c:v>([^<]*)<\/c:v>/g)].map((m) => m[1]!)
      );
    });
}

describe("UAE slide 3: an approximate table cell is in its column's millions (root)", () => {
  it("the facts read 3.47 → 4.4 and 3.3 → 3.31 million b/d", () => {
    const f = readFacts(input());
    const v = (w: string) => f.book.get(refOf(f, w))!;
    expect(["3.47", "4.4", "3.3", "3.31"].map((w) => v(w).value)).toEqual([
      3_470_000, 4_400_000, 3_300_000, 3_310_000,
    ]);
    for (const w of ["4.4", "3.3"])
      expect(v(w).measure).toMatchObject({ scale: "million", unit: "b/d" });
  });

  it("the page's SVG labels read 3.47 → 4.4 and 3.3 → 3.31, under 'million b/d', and nothing a million times smaller", () => {
    const kit = kitOf(input());
    const { deck, page } = deckOf(kit);
    const html = deck.slides.find((s) => s.id === page)!.html;
    const [prod, exp] = chartWords(html);
    expect(prod).toEqual(
      expect.arrayContaining(["Crude production", "million b/d", "3.47", "4.4"])
    );
    expect(exp).toEqual(
      expect.arrayContaining(["Crude + condensate exports", "million b/d", "3.3", "3.31"])
    );
    expect(html).not.toMatch(/0\.00000/);
    // The figure spans in the words agree with the charts.
    expect(html).toMatch(/3\.47[^<]*million/);
  });

  it("the .pptx's native charts hold 3.47 → 4.4 and 3.3 → 3.31 in <c:v>", async () => {
    const kit = kitOf(input());
    const { deck } = deckOf(kit);
    const charts = await pptxChartValues(deck, kit);
    expect(charts).toHaveLength(2);
    expect(charts[0]!.map(Number)).toEqual([3.47, 4.4]);
    expect(charts[1]!.map(Number)).toEqual([3.3, 3.31]);
  });
});

const facts = (text: string): Facts =>
  readFacts({
    title: "t",
    sources: [{ id: "S1", title: "s", publisher: "IEA", text }],
    citations: [{ n: 1, title: "report" }],
  });

const linePage = (f: Facts, refs: string[]) =>
  assemblePage(
    {
      title: "Output rose in October",
      label: "Label",
      html: `<div data-chart="c1" style="height:300px"></div>`,
      charts: [
        {
          id: "c1",
          type: "line",
          title: "Crude production",
          series: [
            {
              name: "Crude production",
              points: refs.map((ref, i) => ({
                label: ["February", "October"][i]!,
                value: { ref },
              })),
            },
          ],
        },
      ],
    } as never,
    { facts: f, palette: paletteOf("classic"), rowTitle: "x", sources: ["S1"] }
  );

describe("code verifies a chart's values: a scale step alone is never drawn silently", () => {
  it("'3.47 million b/d' beside a bare 'around 4.4': drawn as written (4.4, not 0.0000044), and the writer hears of it", () => {
    const f = facts(
      "Crude production was 3.47 million b/d in February and around 4.4 in October [1]."
    );
    const refs = ["3.47 million", "4.4"].map(
      (w) => [...f.figures.values()].find((x) => x.written.startsWith(w))!.key
    );
    // The bare one really is read as 4.4 plain units: only the chart's check stands between it and the drawing.
    expect(f.book.get(refs[1]!)!.value).toBe(4.4);
    const p = linePage(f, refs);
    const [words] = chartWords(p.body);
    expect(words).toEqual(expect.arrayContaining(["3.47", "4.4"]));
    expect(p.body).not.toMatch(/0\.00000/);
    const step = p.failures.find((x) => x.soft === "check" && /scale word alone/.test(x.text));
    expect(step?.text).toContain('"4.4"');
    expect(step?.refs).toEqual([refs[1]]);
  });

  it("a figure written in full ('4,400,000 b/d') beside '3.47 million b/d' is no scale step: drawn as it is", () => {
    const f = facts(
      "Crude production was 3.47 million b/d in February and 4,400,000 b/d in October [1]."
    );
    const refs = ["3.47 million", "4,400,000"].map(
      (w) => [...f.figures.values()].find((x) => x.written.startsWith(w))!.key
    );
    const p = linePage(f, refs);
    expect(p.failures.some((x) => /scale word alone/.test(x.text))).toBe(false);
    expect(p.body).not.toMatch(/0\.00000/);
  });
});

describe("existing decks: repaired on their next open, share or export (no model call)", () => {
  /** The source's ledger as a session stored it before the fix: the approximate cells read as plain units. */
  function staleLedger(): SourceFigures {
    const got = extractFigures(TABLE, { sourceId: "P3", how: "read" });
    return {
      sourceId: "P3",
      state: "full",
      chars: TABLE.length,
      extractor: 4,
      head: got.head,
      figures: got.figures.map((f) =>
        f.qualifier === "about"
          ? {
              ...f,
              value: f.shown,
              scale: 1,
              tolerance: 0.05,
              measure: { unit: null, currency: null, percent: false, scale: null },
              cell: { ...f.cell!, unit: null },
            }
          : f
      ),
    };
  }

  it("a ledger stored before the fix is re-read in its column's measure, every ref naming the same figure", () => {
    const now = readFacts(input());
    const stale = readFacts(input(TABLE, staleLedger()));
    expect([...stale.figures.keys()]).toEqual([...now.figures.keys()]);
    for (const [k, n] of now.book) expect(stale.book.get(k)!.value).toBe(n.value);
    // A ledger of this version is taken as stored.
    const kept = readFacts(input(TABLE, { ...staleLedger(), extractor: 5 }));
    expect(kept.book.get(refOf(kept, "4.4"))!.value).toBe(4.4);
  });

  it("a deck stored drawn at 0.0000044 is drawn again from its kit; a deck drawn right is left as stored", () => {
    const kit = kitOf(input(TABLE, staleLedger()));
    const { deck, page } = deckOf(kit);
    // As the deck was stored before the fix.
    const stored: SimpleDeck = {
      ...deck,
      slides: deck.slides.map((s) =>
        s.id === page
          ? { ...s, html: s.html.replace(/>4\.4</, ">0.0000044<").replace(/>3\.3</, ">0.0000033<") }
          : s
      ),
    };
    expect(chartWordsIn(stored.slides[1]!.html)).toMatch(/0\.0000044/);
    const shown = withChartsRedrawn(stored, kit);
    const html = shown.slides.find((s) => s.id === page)!.html;
    expect(html).not.toMatch(/0\.00000/);
    expect(chartWords(html)[0]).toEqual(expect.arrayContaining(["3.47", "4.4"]));
    expect(chartWords(html)[1]).toEqual(expect.arrayContaining(["3.3", "3.31"]));
    expect(withChartsRedrawn(deck, kit)).toBe(deck);
    expect(withChartsRedrawn(stored, null)).toBe(stored);
  });

  it("the words route's own drawing: used once, never for a deck with no chart, and a deck that cannot be drawn is as stored", () => {
    // The words route places typed runs on this deck, and keeps the drawing for its check after: a deck with no chart
    // is not drawn before its words are placed, and one that cannot be drawn is placed on its stored page (a refused
    // save answers 409, as before review-1422 N1).
    const kit = kitOf(input(TABLE, staleLedger()));
    const { deck, page } = deckOf(kit);
    const stored: SimpleDeck = {
      ...deck,
      slides: deck.slides.map((s) =>
        s.id === page ? { ...s, html: s.html.replace(/>4\.4</, ">0.0000044<") } : s
      ),
    };
    let draws = 0;
    const drawNow = () => (draws++, rebuildDeck(stored, kit).deck);
    expect(withChartsRedrawn(stored, kit, drawNow).slides.find((s) => s.id === page)!.html).toBe(
      withChartsRedrawn(stored, kit).slides.find((s) => s.id === page)!.html
    );
    expect(draws).toBe(1);
    const chartless: SimpleDeck = {
      ...stored,
      slides: stored.slides.map((s) => ({ ...s, charts: [] })),
    };
    expect(withChartsRedrawn(chartless, kit, drawNow)).toBe(chartless);
    expect(draws).toBe(1);
    const cannot = () => {
      throw new Error("slide has no written form");
    };
    expect(withChartsRedrawn(stored, kit, cannot)).toBe(stored);
  });
});
