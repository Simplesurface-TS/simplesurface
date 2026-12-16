/**
 * W3-A (w3a-2): Cobalt and Ledger (bench/seed-cobalt-ledger-styles.ts), proven against the lessons of Charter:
 * - every chart example draws its chart in the Style's form, with its own planned kind: no chart-kind finding and no
 *   fit round (Charter's rail broke example-hero-exhibit on the 6 Dec walk);
 * - the studio's publish check passes each with no warning, so none names a chart-bearing example;
 * - Cobalt's hero and key-figure pages read its own examples, which lead with the hero its blue panel stands;
 * - Ledger's double-rule masthead is a real element (kit.label_rule "double"), and the PPTX draws it as two lines;
 * - the panel and the masthead reach the PPTX as shapes, with no picture.
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { SlideKitSchema, SlideLookSchema, type SimpleDeck } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import { lookPalette, paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, sendsRound } from "../assemble.js";
import { rebuildDeck } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { exampleNamed, examplesFor, slideExamples, type SlideExample } from "../examples.js";
import { writerExamples } from "../make.js";
import { houseCss, MAST_RULE } from "../frame.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { exampleGuardProblems, lookFormProblems, lookSampleCheck } from "../bench/checks.js";
import { SEED_DECKS } from "../bench/seed.js";
import { SEED_COBALT_LEDGER_STYLES } from "../bench/seed-cobalt-ledger-styles.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";
import { heroFirst, rowOf, typedDeck } from "./fixtures/forms-look.js";

const COBALT = lookRecord("cobalt")!;
const LEDGER = lookRecord("ledger")!;
const BLUE = "1E3BFF";
const INK = "141414";
const OWN = ["example-hero-exhibit-panel", "example-key-figures-panel"];
const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

/**
 * An example drawn with its own sample facts in its type's form under the run's Style, its plan row's chart the kind
 * it draws (the page a writer that copies it faithfully would return).
 */
function drawn(ex: SlideExample) {
  const f = JSON.parse(ex.facts) as { sources: { id: string }[] };
  const facts = readFacts({ title: ex.title, sources: f.sources, citations: [] } as never);
  const charts = JSON.parse(ex.charts) as { type: string }[];
  return assemblePage(
    { label: ex.label, title: ex.title, html: ex.html, charts },
    {
      facts,
      palette: paletteOf("classic"),
      rowTitle: ex.title.replace(/<\/?em>/g, ""),
      sources: f.sources.map((s) => s.id),
      ...(ex.type ? { type: ex.type } : {}),
      ...(charts[0] ? { chart: charts[0].type } : {}),
    }
  );
}

/** Every example a Style's pages can read that carries a chart: the house ones, and the Style-only ones. */
const chartExamples = () => slideExamples().filter((e) => /data-chart=/.test(e.html));

/** WCAG relative luminance of a #RRGGBB colour, and the contrast ratio of two. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The text runs of a slide part. */
const runsOf = (xml: string) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]!.trim());

describe("Cobalt and Ledger, the records", () => {
  it("are seeded valid, offered, in the registry's faces and the kit's schema", () => {
    expect(SEED_COBALT_LEDGER_STYLES.map(([id]) => id)).toEqual(["cobalt", "ledger"]);
    for (const rec of [COBALT, LEDGER]) {
      expect(SlideLookSchema.safeParse(rec).success).toBe(true);
      expect(SlideKitSchema.partial().safeParse(rec.kit).success).toBe(true);
    }
    expect(COBALT.kit).toMatchObject({
      font: "IBM Plex Sans",
      title_font: "Space Grotesk",
      mono: "IBM Plex Mono",
    });
    expect(LEDGER.kit).toMatchObject({
      font: "Source Serif 4",
      title_font: "Archivo",
      mono: "IBM Plex Mono",
      label_rule: "double",
    });
  });

  it("Cobalt stands key figures in a left panel and a hero in a right one, each read from its own example", () => {
    expect(COBALT.forms).toEqual({
      key_figures: { frame: "panel", side: "left", example: "example-key-figures-panel" },
      hero: { frame: "panel", side: "right", example: "example-hero-exhibit-panel" },
      cover: { variant: "side" },
    });
    // Ledger frames no page: its forms are its cover's alone.
    expect(LEDGER.forms).toEqual({ cover: { variant: "masthead" } });
  });

  it("keep to the W3 rules: no icon margin or border, no balanced block but the title", () => {
    for (const rec of [COBALT, LEDGER]) {
      const css = rec.kit.css ?? "";
      for (const rule of css.split("\n").filter((r) => /\.ss-icon\b/.test(r)))
        expect(rule).not.toMatch(/margin|border/);
      expect(css).not.toMatch(/text-wrap:\s*balance/);
    }
  });

  // Review-1410 L2: Cobalt frames pages, so a chart draws its nth series from palette.series; #8C9BFF and #B9C3FF were
  // 2.55 and 1.71 on the white. Ledger's are pinned too, for the day its charts take them (F1).
  it.each([
    ["cobalt", "#1E3BFF", "#0A0F2C"],
    ["ledger", "#C2410C", "#141414"],
  ])(
    "%s's every chart series is at least 3:1 on its ground, distinct, its two leads first",
    (id, lead, second) => {
      const { slides, series } = lookRecord(id)!.palette;
      expect(series!.slice(0, 2)).toEqual([lead, second]);
      expect(series!.length).toBeGreaterThanOrEqual(6);
      for (const c of series!)
        expect(contrast(c, slides.ground!), `${id} ${c}`).toBeGreaterThanOrEqual(3);
      expect(new Set(series!.map((c) => c.toUpperCase())).size).toBe(series!.length);
    }
  );

  it("Cobalt's charts draw those series: every one the design palette holds for its own is at least 3:1", () => {
    const drawn = lookPalette(COBALT).series;
    for (const c of COBALT.palette.series!) expect(drawn).toContain(c);
    for (const c of drawn.slice(0, COBALT.palette.series!.length))
      expect(contrast(c, "#FFFFFF"), c).toBeGreaterThanOrEqual(3);
  });

  it("leave a writer's tint and dark on a card or tile: no plain .ss-card or .ss-tile rule sets a fill unanswered", () => {
    for (const rec of [COBALT, LEDGER]) {
      const rules = (rec.kit.css ?? "").split("\n");
      // A plain .ss-card fill would come after the house .ss-tint and win (example-sources-method's tinted card).
      expect(rules.filter((r) => /^\.ss-card\{[^}]*background/.test(r))).toEqual([]);
      // A dark card keeps the house fill, so on a dark page it stands on the dark panel, not the ground's own colour.
      expect(rules.filter((r) => /^\.ss-card\.ss-dark\{[^}]*background/.test(r))).toEqual([]);
      // The tiles are unfilled, so a tinted or dark one is answered after them.
      expect(rules.some((r) => /^\.ss-tile\{[^}]*background:transparent/.test(r))).toBe(true);
      expect(rules).toContain(".ss-tile.ss-tint{background:var(--tint);padding:18px 20px}");
      expect(rules).toContain(".ss-tile.ss-dark{background:var(--band);padding:18px 20px}");
    }
  });
});

describe("Lesson 1: every chart example draws its chart in the Style's form", () => {
  it.each(["cobalt", "ledger"])(
    "%s: each chart example, with its own planned kind, draws it with no chart-kind finding and no round",
    (id) => {
      const rec = lookRecord(id)!;
      const names = chartExamples().map((e) => e.name);
      // The house chart examples the brief names, and the Style-only ones, all drawn.
      for (const n of [
        "example-bridge",
        "example-chart-reading-note",
        "example-chart-side-claims",
        "example-hero-exhibit",
        ...OWN.slice(0, 1),
      ])
        expect(names).toContain(n);
      // A Style-only example is drawn only in the Style that names it (Charter's rail hero is never Cobalt's).
      const named = new Set(Object.values(rec.forms ?? {}).map((f) => f?.example));
      for (const ex of chartExamples()) {
        if (!ex.deckTypes?.length && !named.has(ex.name)) continue;
        const a = withLook(rec, () => drawn(ex), id);
        const kinds = (JSON.parse(ex.charts) as { id: string }[]).map((c) => c.id);
        expect(a.charts, `${id} ${ex.name}`).toEqual(kinds);
        expect(a.chartMiss, `${id} ${ex.name}`).toBeUndefined();
        expect(
          a.failures.filter(sendsRound).map((f) => f.soft),
          `${id} ${ex.name}`
        ).toEqual([]);
        expect(a.fit.over ?? false, `${id} ${ex.name}`).toBe(false);
      }
    },
    60_000
  );

  it("Cobalt's own hero example stands its hero in the right panel and gives the chart the column", () => {
    const a = withLook(COBALT, () => drawn(exampleNamed("example-hero-exhibit-panel")!), "cobalt");
    expect(a.form).toMatchObject({ frame: "panel", side: "right", type: "hero" });
    expect(a.charts).toEqual(["c1"]);
    expect(a.fit.side).toBeGreaterThan(0);
    expect(a.fit.wide ?? 0).toBe(0);
    expect(a.fit.scale).toBe(1);
    expect(a.failures).toEqual([]);
  });

  it("Cobalt's own key-figures example stands its lead figure in the left panel, and reads full", () => {
    const a = withLook(COBALT, () => drawn(exampleNamed("example-key-figures-panel")!), "cobalt");
    expect(a.form).toMatchObject({ frame: "panel", side: "left", type: "key_figures" });
    expect(a.fit.side).toBeGreaterThan(0);
    expect(a.fit.scale).toBe(1);
    expect(a.fit.fill).toBeGreaterThan(0.75);
    expect(a.failures).toEqual([]);
  });
});

describe("Lesson 2: the studio's publish check names no chart-bearing example for either Style", () => {
  it.each(["cobalt", "ledger"])(
    "%s passes with no warning at all",
    (id) => {
      const r = lookSampleCheck(id, { ...lookRecord(id)!, draft: false });
      expect(r).toEqual({ id: "slides_look_samples", ok: true });
    },
    60_000
  );

  it("Cobalt's forms name examples the guard holds to its panel, and they pass", () => {
    expect(lookFormProblems("cobalt", COBALT)).toEqual([]);
    expect(lookFormProblems("ledger", LEDGER)).toEqual([]);
    for (const n of OWN) expect(exampleGuardProblems(exampleNamed(n)!), n).toEqual([]);
  }, 60_000);
});

describe("Cobalt's own examples", () => {
  it("are published, typed, and offered to no planner", () => {
    expect(exampleNamed(OWN[0]!)).toMatchObject({ type: "hero", deckTypes: [] });
    expect(exampleNamed(OWN[1]!)).toMatchObject({ type: "key_figures", deckTypes: [] });
    for (const deck of [null, ...SEED_DECKS])
      for (const n of OWN) expect(examplesFor(deck).map((e) => e.name)).not.toContain(n);
  });

  it("a hero or key-figures row reads them in Cobalt; in Ledger and Classic the row's own stands", () => {
    const hero = { ...rowOf("hero"), example: "example-hero-exhibit" };
    const kf = { ...rowOf("key_figures"), example: "example-kpi-band" };
    const names = (id: string, row: typeof hero) =>
      withLook(lookRecord(id)!, () => writerExamples(row), id).examples.map((e) => e.name);
    expect(names("cobalt", hero)).toEqual(["example-hero-exhibit-panel"]);
    expect(names("cobalt", kf)).toEqual(["example-key-figures-panel"]);
    expect(names("ledger", hero)).toEqual(["example-hero-exhibit"]);
    expect(names("classic", kf)).toEqual(["example-kpi-band"]);
    // A chart row keeps its own example in Cobalt: only hero and key-figure pages stand in the panel.
    const chart = { ...rowOf("chart"), example: "example-chart-reading-note" };
    expect(names("cobalt", chart)).toEqual(["example-chart-reading-note"]);
  });
});

/** The battery deck, its first page typed key figures and its fourth hero, each leading with a hero. */
function cobaltDeck(): SimpleDeck {
  const written = batteryWritten({ pages: 4 });
  const heroed = new Set([written.slides[1]!.id, written.slides[4]!.id]);
  const deck = {
    ...written,
    slides: written.slides.map((s) =>
      heroed.has(s.id) ? { ...s, env: { ...s.env!, html: heroFirst(s.env!.html, "the lead") } } : s
    ),
  };
  return typedDeck(deck, {
    [written.slides[1]!.id]: "key_figures",
    [written.slides[4]!.id]: "hero",
  });
}

describe("Cobalt on a deck and in the PPTX", () => {
  it("frames the typed pages in the panel, the rest in the house frame, and draws the side cover", () => {
    const { deck } = rebuildDeck(cobaltDeck(), { ...KIT, look: "cobalt" });
    const [cover, kf, a, b, hero] = deck.slides;
    expect(cover!.html).toContain("ss-cover-v-side");
    expect(kf!.html).toContain("ss-form-panel ss-type-key_figures ss-side-left");
    expect(hero!.html).toContain("ss-form-panel ss-type-hero ss-side-right");
    for (const s of [a!, b!]) expect(s.html).not.toContain("ss-form-panel");
    expect(deck.css).toContain(`--d-ground:#${BLUE}`);
  });

  it("the panel reaches the HTML-only PPTX as a blue shape, its hero as words, with no picture", async () => {
    const { deck } = rebuildDeck(cobaltDeck(), { ...KIT, look: "cobalt" });
    const bytes = await deckPptx(deck, { ...htmlOnly, kit: { ...KIT, look: "cobalt" } });
    const parts = unzipSync(new Uint8Array(bytes));
    for (const n of [2, 5]) {
      const xml = strFromU8(parts[`ppt/slides/slide${n}.xml`]!);
      expect(xml).toMatch(new RegExp(`<p:sp>(?:(?!</p:sp>).)*<a:srgbClr val="${BLUE}"`, "s"));
      expect(runsOf(xml).some((r) => r.includes("(test hero)"))).toBe(true);
    }
    expect(Object.keys(parts).filter((p) => /^ppt\/media\/.*\.(png|svg)$/.test(p))).toEqual([]);
  });
});

describe("Ledger's double-rule masthead is a real element (kit.label_rule)", () => {
  it("each page in the house frame carries it; the cover is the masthead variant", () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "ledger" });
    const [cover, ...pages] = deck.slides;
    expect(cover!.html).toContain("ss-cover-v-masthead");
    for (const s of pages) expect(s.html, s.id).toContain('<div class="ss-labelrow">');
    for (const s of pages.filter((p) => !/ss-sources|class="ss-slide ss-src/.test(p.html)))
      expect(s.html, s.id).toMatch(
        /<\/div><div class="ss-mast" aria-hidden="true"><\/div><h1 class="ss-title"/
      );
    expect(deck.css).toContain(
      `.ss-mast{position:absolute;left:64px;right:64px;top:${MAST_RULE.top}px`
    );
  });

  it("the HTML-only PPTX draws it as two lines in the title's ink, not the house hairline", async () => {
    const { deck } = rebuildDeck(batteryWritten(), { ...KIT, look: "ledger" });
    const bytes = await deckPptx(deck, { ...htmlOnly, kit: { ...KIT, look: "ledger" } });
    const xml = strFromU8(unzipSync(new Uint8Array(bytes))["ppt/slides/slide2.xml"]!);
    const lines = [...xml.matchAll(/<p:sp>(?:(?!<\/p:sp>).)*<\/p:sp>/gs)]
      .map((m) => m[0])
      .filter((l) => l.includes('prst="line"'));
    const at = (l: string) => Number(/<a:off x="\d+" y="(\d+)"/.exec(l)![1]);
    const emu = (px: number) => Math.round((px / 96) * 914400);
    // Two full-width lines in the title's ink, at the rule's top and bottom hairlines, and no hairline in its place.
    const inked = lines.filter((l) => l.includes(`<a:srgbClr val="${INK}"`)).map(at);
    for (const y of [MAST_RULE.top, MAST_RULE.top + MAST_RULE.h - 1])
      expect(
        inked.some((v) => Math.abs(v - emu(y)) < emu(0.5)),
        `a line at ${y}px`
      ).toBe(true);
    const grid = LEDGER.palette.slides.grid!.slice(1);
    const hairlines = lines.filter((l) => l.includes(`<a:srgbClr val="${grid}"`)).map(at);
    expect(hairlines.some((v) => Math.abs(v - emu(36 + 27)) < emu(0.5))).toBe(false);
  });

  it("is not drawn without the flag: Classic, Editorial and Charter have no masthead rule or its CSS", () => {
    for (const id of ["classic", "editorial", "charter"]) {
      const { deck } = rebuildDeck(batteryWritten({ pages: 2 }), { ...KIT, look: id });
      expect(deck.css, id).not.toContain(".ss-mast");
      for (const s of deck.slides) expect(s.html, id).not.toContain("ss-mast");
    }
    // In Ledger the rule hides the row's own hairline, so the two never draw together.
    const css = withLook(LEDGER, () => houseCss(paletteOf("ledger")), "ledger");
    expect(css).toContain(".ss-head:has(>.ss-mast)>.ss-labelrow{border-bottom-color:transparent}");
  });

  it("a written body cannot pose as it: the class is the frame's, and code strips it from the body", () => {
    const a = withLook(
      LEDGER,
      () =>
        assemblePage(
          {
            label: "x",
            title: "A page",
            html: '<div class="ss-mast">Fake rule</div><p>Words.</p>',
            charts: [],
          },
          {
            facts: readFacts({ title: "A page", sources: [], citations: [] } as never),
            palette: paletteOf("ledger"),
            rowTitle: "A page",
            sources: [],
          }
        ),
      "ledger"
    );
    expect(a.body).not.toContain("ss-mast");
    expect(a.body).toContain("Fake rule");
  });
});
