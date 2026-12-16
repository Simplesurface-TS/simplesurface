/**
 * W3-B: Charter, the first Wave 3 Style (bench/seed-formal-styles.ts): every page beside its burgundy rail, the cover
 * centred on the burgundy ground, its charts in its own colours. And the three gaps in the shared machinery it found:
 * a light Style's charts took classic's teal and grey; the example guard drew a Style's `all` form where it meant the
 * house frame; the studio refused a rail Style for a house example's figure run wide by the rail's narrower column
 * (now a warning, and only that: review of #1395, F1).
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideKitSchema, SlideLookSchema, type SimpleDeck } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { lookPalette, paletteOf } from "../../slide-maker/theme.js";
import { figureLinesOf, framedPage, rebuildDeck } from "../deck.js";
import { keptWhole } from "../change.js";
import { assemblePage } from "../assemble.js";
import { readFacts } from "../../slide-maker/facts.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { exampleGuardProblems, lookFormProblems } from "../bench/checks.js";
import { lookSampleProblems, previewLook } from "../bench/look-studio.js";
import { SEED_FORMAL_STYLES } from "../bench/seed-formal-styles.js";
import { exampleNamed } from "../examples.js";
import { allSections } from "../bench/catalogue.js";
import { roman } from "../frame.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { chartDeck, GALLERY, GALLERY_KIT } from "./fixtures/chart-gallery.js";

const CHARTER = lookRecord("charter")!;
const BURGUNDY = "#7A1E36";
const CLASSIC_TEAL = "#1F9A90";
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

describe("Charter", () => {
  it("is seeded from the formal Styles, valid, offered and named for its rail", () => {
    expect(SEED_FORMAL_STYLES.map(([id]) => id)).toEqual(["charter"]);
    expect(SlideLookSchema.safeParse(CHARTER).success).toBe(true);
    expect(CHARTER.forms).toEqual({
      all: { frame: "rail" },
      cover: { variant: "centred" },
      hero: { example: "example-hero-exhibit-rail" },
    });
    expect(CHARTER.kit).toMatchObject({ font: "Geist", title_font: "EB Garamond" });
  });

  it("frames every page in the rail and draws the centred cover", () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "charter" });
    const [cover, ...pages] = deck.slides;
    expect(cover!.html).toContain("ss-cover-v-centred");
    for (const s of pages) expect(s.html, s.id).toContain("ss-form-rail");
    expect(deck.css).toContain("--d-ground:#7A1E36");
  });

  it("keeps to the W3 rules: no icon margin or border, no balanced block but the title", () => {
    const css = CHARTER.kit.css ?? "";
    for (const rule of css.split("\n").filter((r) => /\.ss-icon\b/.test(r)))
      expect(rule).not.toMatch(/margin|border/);
    expect(css).not.toMatch(/text-wrap:\s*balance/);
  });

  it("names its own hero example, which fits its rail, so its forms' guard has nothing to refuse", () => {
    expect(lookFormProblems("charter", CHARTER)).toEqual([]);
  });

  it("the rail, its nav and the page number reach the PPTX as shapes and words, not a picture", async () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "charter" });
    const bytes = await deckPptx(deck, { ...htmlOnly, kit: { ...KIT, look: "charter" } });
    const parts = unzipSync(new Uint8Array(bytes));
    const slide2 = strFromU8(parts["ppt/slides/slide2.xml"]!);
    // The rail is a burgundy shape; the section's numeral and every nav item are text runs.
    expect(slide2).toMatch(
      new RegExp(`<p:sp>(?:(?!</p:sp>).)*<a:srgbClr val="${BURGUNDY.slice(1)}"`, "s")
    );
    const runs = [...slide2.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]!.trim());
    expect(runs).toContain("02");
    for (const item of deck.slides[1]!.html.match(/class="ss-nav-i[^"]*">[^<]+/g)!)
      expect(runs).toContain(item.replace(/^.*">/, ""));
    expect(Object.keys(parts).filter((p) => /^ppt\/media\/.*\.png$/.test(p))).toEqual([]);
  });
});

describe("a formed Style draws its charts in its own colours (shared: slide-maker/theme.ts drawnInLook)", () => {
  it("Charter's lead mark and context are its own; classic and Editorial keep theirs", () => {
    expect(paletteOf("charter").accent).toBe(BURGUNDY);
    expect(paletteOf("charter").grey).toBe(CHARTER.palette.slides.seriesContext);
    // Editorial on a light ground keeps classic's chart colours, exactly as before.
    expect(paletteOf("editorial").accent).toBe(paletteOf("classic").accent);
    expect(paletteOf("editorial").grey).toBe(paletteOf("classic").grey);
  });

  it("a cover variant alone moves no chart colour: only forms that reframe the pages do", () => {
    const classic = lookRecord("classic")!;
    const covered = lookPalette({ ...classic, forms: { cover: { variant: "centred" } } });
    expect(covered.accent).toBe(paletteOf("classic").accent);
    expect(covered.ink).toBe(paletteOf("classic").ink);
    // Review of #1395, F3: a frame on the cover entry frames no page (frame.ts pageForms), so it moves no colour either.
    const coverFramed = lookPalette({
      ...classic,
      forms: { cover: { frame: "rail", variant: "centred" } },
    });
    expect(coverFramed.ink).toBe(paletteOf("classic").ink);
    expect(coverFramed.accent).toBe(paletteOf("classic").accent);
    const railed = lookPalette({ ...classic, forms: { all: { frame: "rail" } } });
    expect(railed.ink).toBe(classic.palette.slides.body ?? classic.palette.slides.ink);
  });

  it("a column chart in Charter is burgundy, not classic teal", () => {
    const { deck } = chartDeck({ ...GALLERY_KIT, look: "charter" }, { column: GALLERY.column! });
    const page = deck.slides[1]!.html;
    expect(page).toContain(BURGUNDY);
    expect(page).not.toContain(CLASSIC_TEAL);
  });
});

describe("a Style whose `all` entry frames every page (shared: bench/checks.ts, bench/look-studio.ts)", () => {
  it("the example guard draws each house example in the house frame, not the Style's rail", () => {
    // In Charter's 840px rail column this example's figure runs wide (the studio below sees it); in the house frame
    // the guard draws it in, it fits.
    const dark = previewLook("charter").slides.find((s) => s.key === "example/example-dark-turn")!;
    expect(dark.checks.find((c) => c.id === "fit")!.why).toMatch(
      /wider than its box in this Style's rail/
    );
    expect(exampleGuardProblems(exampleNamed("example-dark-turn")!)).toEqual([]);
  }, 30_000);

  it("the studio previews a house example in the rail; a figure running wide only there is a warning", () => {
    const p = previewLook("charter");
    const page = p.slides.find((s) => s.key === "example/example-hero-number")!;
    expect(page.html).toContain("ss-form-rail");
    const fit = page.checks.find((c) => c.id === "fit")!;
    expect(fit).toMatchObject({ ok: true, warn: true });
    expect(fit.why).toMatch(/rail \(fits in the house frame it is written for\)/);
    expect(lookSampleProblems("charter", CHARTER)).toEqual([]);
  }, 30_000);

  it("a figure the Style's own CSS runs wide, in the house frame too, still stops it", () => {
    const wide = {
      ...CHARTER,
      kit: { ...CHARTER.kit, css: `${CHARTER.kit.css}\n.ss-hero-value{letter-spacing:.5em}` },
    };
    expect(lookSampleProblems("charter", wide, 30)).toContain(
      "fit on examples Example: hero number: 1 figure is wider than its box"
    );
  }, 30_000);

  // Review of #1395, F1: the house drawing alone drops the form's classes, so CSS the Style scopes to its form never
  // applied there, and its overflow came back as a warning.
  it("a figure its CSS scoped to the rail runs wide still stops it", () => {
    const wide = {
      ...CHARTER,
      kit: {
        ...CHARTER.kit,
        css: `${CHARTER.kit.css}\n.ss-form-rail .ss-hero-value{letter-spacing:.5em}`,
      },
    };
    expect(lookSampleProblems("charter", wide, 30)).toContain(
      "fit on examples Example: hero number: 1 figure is wider than its box"
    );
  }, 30_000);

  it("a body too tall even at the smallest size is never a warning, whatever the frame", () => {
    const tall = {
      ...CHARTER,
      kit: {
        ...CHARTER.kit,
        css: `${CHARTER.kit.css}\n.ss-form-rail .ss-body p,.ss-form-rail .ss-body li{font-size:72px;line-height:1.5}`,
      },
    };
    const examples = lookSampleProblems("charter", tall, 200).filter((x) =>
      x.startsWith("fit on examples")
    );
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.join("\n")).toMatch(/too tall for its box even drawn at the smallest size/);
    // Hero number is both too tall and (in the rail's column) wide: the too-tall failure alone keeps it from a warning.
    expect(examples).toContain(
      "fit on examples Example: hero number: The body is too tall for its box even drawn at the smallest size"
    );
  }, 30_000);

  // Review of #1395, F5: the example a Style names for a type is held to its form, a figure wide only there included.
  it("the example a Style names for a type is held to fit its form", () => {
    const named = {
      ...CHARTER,
      forms: { ...CHARTER.forms, hero: { frame: "rail" as const, example: "example-hero-number" } },
    };
    expect(lookSampleProblems("charter", named, 30)).toContain(
      "fit on examples Example: hero number: 1 figure is wider than its box"
    );
  }, 30_000);
});

/** The battery deck with its pages in two of the Bench's sections, so a rail heads its column with a section. */
function sectioned(): SimpleDeck {
  const [a, b] = allSections();
  const plain = batteryWritten();
  if (plain.plan?.v !== 2) throw new Error("not a plan v2");
  const rows = { ...plain.plan.rows };
  plain.slides
    .slice(1)
    .forEach((s, i) => (rows[s.id] = { ...rows[s.id]!, section: i < 2 ? a!.id : b!.id }));
  return { ...plain, plan: { ...plain.plan, rows } };
}

const runsOf = (xml: string) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]!.trim());

async function htmlOnlySlides(deck: SimpleDeck, look: string): Promise<string[]> {
  const bytes = await deckPptx(deck, { ...htmlOnly, kit: { ...KIT, look } });
  const parts = unzipSync(new Uint8Array(bytes));
  return deck.slides.map((_s, i) => strFromU8(parts[`ppt/slides/slide${i + 1}.xml`]!));
}

describe("the kit's label face, rail numeral and figure lines (CTO answers 2 to 4, W3-B)", () => {
  it("the kit takes a registry text face for its labels, a Roman rail numeral and figure lines; nothing else", () => {
    expect(SlideKitSchema.safeParse({ mono: "Geist" }).success).toBe(true);
    expect(SlideKitSchema.safeParse({ mono: "IBM Plex Mono" }).success).toBe(true);
    expect(SlideKitSchema.safeParse({ mono: "Comic Sans MS" }).success).toBe(false);
    expect(SlideKitSchema.safeParse({ rail_numeral: "roman", figure_labels: true }).success).toBe(
      true
    );
    expect(SlideKitSchema.safeParse({ rail_numeral: "greek" }).success).toBe(false);
    expect([1, 2, 3, 4, 9, 14, 40, 2026].map(roman)).toEqual([
      "I",
      "II",
      "III",
      "IV",
      "IX",
      "XIV",
      "XL",
      "MMXXVI",
    ]);
  });

  it("Charter's labels are in Geist: its stack, its 500 embedded, no monospace face anywhere, the PPTX in its two faces", async () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "charter" });
    expect(deck.css).toMatch(/--ss-font-mono:"Geist", Arial/);
    expect(deck.css).not.toMatch(/IBM Plex Mono|JetBrains Mono|Courier New/);
    expect(deck.css).toMatch(/font-family:"?Geist"?;[^}]*font-weight:500/);
    const faces = new Set(
      (await htmlOnlySlides(deck, "charter")).flatMap((x) =>
        [...x.matchAll(/typeface="([^"]+)"/g)].map((m) => m[1])
      )
    );
    expect([...faces].sort()).toEqual(["EB Garamond", "Geist"]);
    // Classic keeps its monospace labels.
    const classic = rebuildDeck(batteryWritten(), KIT).deck;
    expect(classic.css).toMatch(/--ss-font-mono:"IBM Plex Mono", "Courier New", monospace/);
  });

  it("a rail is headed by no section where the deck type does not plan them: the rows' sections are the examples'", () => {
    // fix-charter-r5: the default deck type does not have the planner name sections; the label row names each page, and
    // the Roman numerals of a planner's sections are held in charter-r5.test.ts.
    const { deck } = rebuildDeck(sectioned(), { ...KIT, look: "charter" });
    for (const s of deck.slides.slice(1, 6)) {
      expect(s.html).toContain("ss-form-rail");
      expect(s.html).not.toContain("ss-rail-mark");
    }
  });

  it("numbers each chart's and table's line through the deck, as words in the PPTX; classic draws none", async () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "charter" });
    const lines = deck.slides.flatMap((s) =>
      [
        ...s.html.matchAll(
          /<p class="ss-figlabel"><span class="ss-fig-n" data-k="(?:figure|table)">([^<]*)<\/span><\/p>/g
        ),
      ].map((m) => m[1])
    );
    expect(lines).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    // Each line stands just before its chart or table.
    expect(deck.slides[1]!.html).toMatch(/Table 1<\/span><\/p><table class="ss-table/);
    expect(deck.slides[2]!.html).toMatch(/Figure 1<\/span><\/p><div[^>]*class="ss-chart"/);
    const xml = await htmlOnlySlides(deck, "charter");
    expect(runsOf(xml[1]!)).toContain("Table 1");
    expect(runsOf(xml[4]!)).toContain("Figure 3");
    const classic = rebuildDeck(batteryWritten(), KIT).deck;
    expect(classic.css).not.toContain("ss-figlabel");
    for (const s of classic.slides) expect(s.html).not.toContain("ss-fig-n");
  });

  it("a page framed alone (a deck being made or changed) keeps its lines unnumbered; a line the writer copied is drawn once", () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "charter" });
    // The deck as saved is numbered through; a page framed with no count (make.ts, change.ts) shows the word only.
    const facts = readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [{ n: 1, title: "Sales", url: "https://example.org/a" }],
    } as never);
    const alone = withLook(
      CHARTER,
      () => {
        const a = assemblePage(
          {
            label: "L",
            title: "A table page",
            html: '<table class="ss-table"><tr><th>A</th></tr><tr><td>words</td></tr></table>',
          },
          {
            facts,
            palette: paletteOf("charter"),
            rowTitle: "A table page",
            sources: ["P1"],
            type: "two_column",
          }
        );
        return framedPage(a, { id: "x", page: 3, marker: "" }).html;
      },
      "charter"
    );
    expect(alone).toMatch(
      /<p [^>]*class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table<\/span><\/p><table/
    );
    expect(deck.slides.some((s) => s.html.includes(">Table 1<"))).toBe(true);
    // A writer that copies the line's class gets it taken out: one line, code's.
    const copied = rebuildDeck(
      {
        ...batteryWritten(),
        slides: batteryWritten().slides.map((s, i) =>
          i === 2 && s.env
            ? { ...s, env: { ...s.env, html: `<p class="ss-figlabel">Figure 9</p>${s.env.html}` } }
            : s
        ),
      },
      { ...KIT, look: "charter" }
    ).deck;
    expect(copied.slides[2]!.html.match(/ss-figlabel/g)).toHaveLength(1);
    expect(copied.slides[2]!.html).not.toContain("Figure 9");
  });
});

/** The battery deck written with page `i`'s reply changed by `f` (the env as the maker keeps it). */
function withPage(i: number, f: (e: NonNullable<SimpleDeck["slides"][number]["env"]>) => object) {
  const d = batteryWritten();
  return {
    ...d,
    slides: d.slides.map((s, k) => (k === i && s.env ? { ...s, env: f(s.env) } : s)),
  } as SimpleDeck;
}
const CK = { ...KIT, look: "charter" };
const linesOf = (d: SimpleDeck) => d.slides.map((s) => figureLinesOf(s.html)).filter(Boolean);
/** Slide 2's reply (the Figure 1 page) with its chart taken out. */
const noChart = () =>
  withPage(2, (e) => {
    const html = e.html.replace(/<div data-chart="c1"[^>]*><\/div>/, "");
    expect(html).not.toBe(e.html);
    return { ...e, html, charts: [] };
  });

describe("Figure and Table numbers stay true (review of #1395, N1, N2, N4, N6)", () => {
  it("a change by asking that takes a chart out, or puts one in, renumbers the pages it kept (N1)", () => {
    const before = rebuildDeck(batteryWritten(), CK).deck;
    expect(linesOf(before)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    const id = before.slides[2]!.id;
    // Slide 3's chart taken out: the pages after it are drawn again, numbered on; the page before keeps its bytes.
    const out = rebuildDeck(noChart(), CK).deck;
    const saved = keptWhole(before, out, new Set([id]), true);
    expect(linesOf(saved)).toEqual(["Table 1", "Figure 1", "Figure 2"]);
    expect(saved.slides[1]).toBe(before.slides[1]);
    expect(saved.slides[3]).not.toBe(before.slides[3]);
    // Put back in: no page shows a number twice.
    const back = keptWhole(out, rebuildDeck(batteryWritten(), CK).deck, new Set([id]), true);
    expect(linesOf(back)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    expect(back.slides[1]).toBe(out.slides[1]);
    // A Style with no figure lines keeps every page the change did not write, as before.
    const classic = rebuildDeck(batteryWritten(), KIT).deck;
    const classicOut = keptWhole(classic, rebuildDeck(noChart(), KIT).deck, new Set([id]), true);
    classicOut.slides.forEach((s, k) => {
      if (k > 0 && k !== 2 && !s.end) expect(s).toBe(classic.slides[k]);
    });
  });

  it("a hidden page's figures count for none of the pages after it (N6)", () => {
    const d = batteryWritten();
    const hidden = {
      ...d,
      slides: d.slides.map((s, k) => (k === 2 ? { ...s, hidden: true as const } : s)),
    };
    const deck = rebuildDeck(hidden as SimpleDeck, CK).deck;
    // The hidden page shows the number the next page shown takes; the pages after it count on without it.
    expect(deck.slides.map((s) => figureLinesOf(s.html))).toEqual([
      "",
      "Table 1",
      "Figure 1",
      "Figure 1",
      "Figure 2",
      ...deck.slides.slice(5).map(() => ""),
    ]);
  });

  it("a chart or table standing in a row or a grid has its line above it, in one box in its place (N2)", async () => {
    // Page 5's chart straight in the row (its flex moved onto the slot), and a table straight in an inline grid.
    const inRow = withPage(4, (e) => ({
      ...e,
      html: e.html.replace(
        '<div class="ss-grow" style="flex:2"><div data-chart="c1" style="height:400px"></div></div>',
        '<div data-chart="c1" class="ss-grow" style="flex:2;height:400px"></div>'
      ),
    }));
    expect(JSON.stringify(inRow)).not.toEqual(JSON.stringify(batteryWritten()));
    const deck = rebuildDeck(inRow, CK).deck;
    const page = deck.slides[4]!.html;
    expect(page).toMatch(
      /<div [^>]*class="ss-row"><div class="ss-figbox ss-grow" style="flex:2"><p class="ss-figlabel"><span class="ss-fig-n" data-k="figure">Figure 3<\/span><\/p><div[^>]*class="ss-chart"/
    );
    // The slot keeps its own height, and nothing but the box stands in the row where the chart stood.
    expect(page).toMatch(
      /class="ss-chart"[^>]*style="height:400px"|style="height:400px"[^>]*class="ss-chart"/
    );
    expect(deck.css).toContain(".ss-figbox{display:flex;flex-direction:column;min-width:0}");
    expect(linesOf(deck)).toEqual(["Table 1", "Figure 1", "Figure 2", "Figure 3"]);
    // The HTML-only PPTX still draws it: the line as words, the chart native (the placed path reads the drawn page).
    const bytes = await deckPptx(deck, { ...htmlOnly, kit: CK });
    const parts = unzipSync(new Uint8Array(bytes));
    expect(runsOf(strFromU8(parts["ppt/slides/slide5.xml"]!))).toContain("Figure 3");
    expect(strFromU8(parts["ppt/slides/_rels/slide5.xml.rels"]!)).toMatch(/charts\/chart\d+\.xml/);
    // A table straight in a grid, and one in a column: boxed in the grid only.
    const tableOf = (html: string) => /<table[\s\S]*?<\/table>/.exec(html)![0];
    const grid = withPage(1, (e) => ({
      ...e,
      html: `<div style="display:grid;grid-template-columns:2fr 1fr;gap:18px">${tableOf(e.html)}<p>Words beside it.</p></div>`,
    }));
    const g = rebuildDeck(grid, CK).deck.slides[1]!.html;
    expect(g).toMatch(
      /<div class="ss-figbox ss-figbox-table"><p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table 1<\/span><\/p><table/
    );
    // The house grid and the hairline grid are grids by their class alone (setsAcross: no inline display).
    for (const cls of ["ss-grid-2", "ss-hairgrid ss-hairgrid-2"]) {
      const inGrid = withPage(1, (e) => ({
        ...e,
        html: `<div class="${cls}">${tableOf(e.html)}<p>Words beside it.</p></div>`,
      }));
      expect(rebuildDeck(inGrid, CK).deck.slides[1]!.html).toMatch(
        new RegExp(
          `<div [^>]*class="${cls}"><div class="ss-figbox ss-figbox-table"><p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table 1</span></p><table`
        )
      );
    }
    // The review's probe: a table straight in a house row, beside a column. Its box is as wide as the table was.
    const row = withPage(1, (e) => ({
      ...e,
      html: `<div class="ss-row">${tableOf(e.html)}<div class="ss-col"><p>Words beside it.</p></div></div>`,
    }));
    const r = rebuildDeck(row, CK).deck;
    expect(r.slides[1]!.html).toMatch(
      /class="ss-row"><div class="ss-figbox ss-figbox-table"><p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table 1<\/span><\/p><table class="ss-table">[\s\S]*<\/table><\/div><div class="ss-col">/
    );
    expect(r.css).toContain(".ss-figbox-table{width:100%}");
    const col = withPage(1, (e) => ({
      ...e,
      html: `<div class="ss-col">${tableOf(e.html)}<p>Words under it.</p></div>`,
    }));
    const c = rebuildDeck(col, CK).deck.slides[1]!.html;
    expect(c).not.toContain("ss-figbox");
    expect(c).toMatch(/Table 1<\/span><\/p><table class="ss-table/);
  });

  it("a figure line the writer wrote: a caption stays as an ordinary line, code's words again go; the writer hears of both (N4)", () => {
    const facts = readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [{ n: 1, title: "Sales", url: "https://example.org/a" }],
    } as never);
    const table = '<table class="ss-table"><tr><th>A</th></tr><tr><td>words</td></tr></table>';
    const draw = (html: string) =>
      withLook(
        CHARTER,
        () =>
          assemblePage(
            { label: "L", title: "A table page", html },
            {
              facts,
              palette: paletteOf("charter"),
              rowTitle: "A table page",
              sources: ["P1"],
              type: "two_column",
            }
          ),
        "charter"
      );
    const caption = draw(`<p class="ss-figlabel ss-note">Sales by region, 2024</p>${table}`);
    expect(caption.body).toContain('<p class="ss-note">Sales by region, 2024</p>');
    expect(caption.body.match(/ss-figlabel/g)).toHaveLength(1);
    const hint = caption.failures.find((f) => f.text.includes("Sales by region, 2024"));
    expect(hint?.soft).toBe("hint");
    // A caption just before its figure stands under code's line; in a row, in the figure's box, not as a column.
    expect(caption.body).toMatch(
      /<p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table<\/span><\/p><p class="ss-note">Sales by region, 2024<\/p><table/
    );
    const inRow = draw(
      `<div class="ss-row"><p class="ss-figlabel">Sales by region, 2024</p>${table}<p>Words beside it.</p></div>`
    );
    expect(inRow.body).toMatch(
      /<div class="ss-row"><div class="ss-figbox ss-figbox-table"><p class="ss-figlabel">[\s\S]*?<\/p><p>Sales by region, 2024<\/p><table[\s\S]*<\/table><\/div><p>Words beside it.<\/p><\/div>/
    );
    // A caption's own number goes (code's line numbers the figure); its words stay.
    const numbered = draw(`<p class="ss-figlabel">Table 2: Sales by region, 2024</p>${table}`);
    expect(numbered.body).toMatch(/Table<\/span><\/p><p>Sales by region, 2024<\/p><table/);
    expect(numbered.body).not.toContain("Table 2");
    // A line that holds its figure: kept, and the figure in it is labelled too.
    const holds = draw(`<div class="ss-figlabel"><p>Sales by region</p>${table}</div>`);
    expect(holds.body).toMatch(
      /<div><p>Sales by region<\/p><p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table<\/span><\/p><table/
    );
    const bare = draw(`<p class="ss-figlabel">Table 4:</p>${table}`);
    expect(bare.body).not.toContain("Table 4");
    expect(bare.failures.some((f) => f.soft === "hint" && f.text.includes("Table 4:"))).toBe(true);
    // A bare line goes whole, punctuated or not: no empty block is left where it stood, and code's line is the only one.
    for (const line of ["Table 4:", "Table 4"]) {
      const b = draw(`<p class="ss-figlabel">${line}</p>${table}`);
      expect(b.body).not.toContain("Table 4");
      expect(b.body).not.toMatch(/<(p|div)\b[^>]*>\s*<\/\1>/);
      expect(b.body).toMatch(
        /^<p class="ss-figlabel"><span class="ss-fig-n" data-k="table">Table<\/span><\/p><table/
      );
    }
  });

  it(
    "the HTML-only PPTX sets labels in a text face at a text face's width, a monospace one wider (N6: monoSlotOf)",
    { timeout: 30_000 },
    async () => {
      // One deck, its label face read as Geist, and as IBM Plex Mono (only the label rule's face named): the mono slot's width
      // alone moves the layout. A long label line in a narrow column takes more lines at the monospace width.
      const long = withPage(4, (e) => ({
        ...e,
        html: e.html.replace(
          '<div class="ss-col ss-grow">',
          '<div class="ss-col ss-grow"><div class="ss-kicker">Queue position, withdrawal rates and connection times across the US grid operators, read together for every region and every year of the decade to the end of 2024, as the operators publish them</div>'
        ),
      }));
      const geist = rebuildDeck(long, CK).deck;
      const plex = {
        ...geist,
        css: geist.css.replace(/(\.ss-kicker\{[^}]*font-family:)"Geist"/, '$1"IBM Plex Mono"'),
      };
      expect(plex.css).not.toBe(geist.css);
      const geo = async (deck: SimpleDeck) => {
        const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit: CK })));
        return deck.slides.map((_s, i) =>
          [
            ...strFromU8(parts[`ppt/slides/slide${i + 1}.xml`]!).matchAll(
              /<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/g
            ),
          ]
            .map((m) => m.slice(1).join(","))
            .join(" ")
        );
      };
      const a = await geo(geist);
      const b = await geo(plex);
      // The cover and the pages with no long label line are laid out alike; the page with it is not.
      expect(a[0]).toBe(b[0]);
      expect(a[4]).not.toBe(b[4]);
    }
  );
});
