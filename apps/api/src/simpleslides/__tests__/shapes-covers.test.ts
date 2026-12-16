/**
 * W2-C: drawn shapes and the cover's variants. A Style with no `forms` draws as before (no shape CSS, today's cover);
 * a formed Style's stylesheet gains the shapes and the variants; the renderer's `shape` items are read and checked; every
 * shape is PowerPoint's own preset geometry in the .pptx, on the placed path and on the path laid out from the HTML.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  SLIDE_COVERS,
  SlideLookSchema,
  type DrawnPage,
  type LayoutShape,
  type SimpleDeck,
  type SlideLookRecord,
} from "@simplesurface/shared";
import { parseDocument } from "htmlparser2";
import { readDrawnPage } from "../../lib/slide-layout.js";
import { applyWords, writtenRuns } from "../hand.js";
import { runsOf } from "./fixtures/runs.js";
import { rebuildDeck, withKitLook, type SlideKit } from "../deck.js";
import { deckContents } from "../deck-contents.js";
import { allSections } from "../bench/catalogue.js";
import { coverTitleFit, deckPptx } from "../export-pptx.js";
import { coverPage, houseCss } from "../frame.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { COVER_GEOMETRY, COVER_PARTS, type CoverVariant } from "../cover-forms.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const classic = () => lookRecord("classic")!;
const formed = (variant?: string): SlideLookRecord =>
  ({ ...classic(), forms: variant ? { cover: { variant } } : { all: {} } }) as SlideLookRecord;
const styleKit = (variant?: string): SlideKit => ({
  ...KIT,
  look: "w2c-test",
  lookRecord: formed(variant),
});

const SHAPES_BODY =
  `<ol class="ss-chevs"><li class="ss-chev">Summary</li><li class="ss-chev ss-on">Demand</li></ol>` +
  `<div class="ss-rule2"></div>` +
  `<table class="ss-table"><tr><th>Test</th><th>Germany</th></tr>` +
  `<tr><td>Grants</td><td><span class="ss-ball ss-ball-3"></span> Good</td></tr>` +
  `<tr><td>Depots</td><td><span class="ss-ball ss-ball-4"></span> Strong</td></tr></table>` +
  `<div class="ss-boxed ss-accent"><div class="ss-boxed-head">A findings</div><p>Demand is real.</p></div>` +
  `<div class="ss-hairgrid ss-hairgrid-3"><div>Matter</div><div>Paper</div><div>Section</div></div>` +
  `<p class="ss-cv-title ss-cover-v-poster ss-contents"><span class="ss-circle"></span> Pending</p>`;

const withShapes = (kit: SlideKit): SimpleDeck =>
  rebuildDeck(
    batteryWritten({
      pages: 2,
      extra: [
        {
          id: "s_shapes00",
          env: { title: "Shapes", label: "Shapes", html: SHAPES_BODY },
          sources: [],
        },
      ],
    }),
    kit
  ).deck;

/** Every preset geometry a .pptx's slides draw, and whether any slide holds a picture. */
function geometry(pptx: Buffer): { prst: string[]; pictures: number } {
  const files = unzipSync(new Uint8Array(pptx));
  const slides = Object.keys(files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  const xml = slides.map((f) => strFromU8(files[f]!)).join("");
  return {
    prst: [...xml.matchAll(/<a:prstGeom prst="([A-Za-z]+)"/g)].map((m) => m[1]!),
    pictures: (xml.match(/<p:pic>/g) ?? []).length,
  };
}

describe("a Style with no forms draws as before", () => {
  it("no shape CSS, and today's cover for no variant, for 'split', and under a picture", () => {
    const plain = withLook(classic(), () => houseCss(paletteOf("classic")), "classic");
    expect(plain).not.toContain("--ss-shape");
    expect(plain).not.toContain("ss-cover-v-poster");
    const c = {
      title: "A deck",
      subtitleHtml: null,
      kicker: "For the board",
      date: "4 December 2026",
      source: "",
    };
    const today = coverPage(c);
    expect(coverPage({ ...c, variant: "split" })).toBe(today);
    expect(coverPage({ ...c, variant: "not-a-variant" })).toBe(today);
    expect(coverPage({ ...c, contents: ["One", "Two"] })).toBe(today);
    const pictured = coverPage({ ...c, picture: "p_000000c3" });
    expect(coverPage({ ...c, variant: "poster", picture: "p_000000c3" })).toBe(pictured);
  });

  it("a formed Style's stylesheet is today's with the shapes and the variants after it", () => {
    const plain = withLook(classic(), () => houseCss(paletteOf("classic")), "classic");
    const css = withLook(formed(), () => houseCss(paletteOf("classic")), "w2c-test");
    expect(css.startsWith(plain)).toBe(true);
    for (const s of [
      "--ss-shape:ball-3",
      "--ss-shape:chevron",
      "--ss-shape:pentagon",
      "--ss-shape:grid-12",
    ])
      expect(css).toContain(s);
    for (const v of SLIDE_COVERS.filter((v) => v !== "split"))
      expect(css).toContain(`.ss-cover.ss-cover-v-${v}{`);
  });

  it("a Classic deck's cover and pages are the same drawn in a formed Style with no cover variant", () => {
    const a = withShapes(KIT);
    const b = withShapes(styleKit());
    expect(b.slides.map((s) => s.html)).toEqual(a.slides.map((s) => s.html));
  });
});

describe("the Style's forms", () => {
  it("takes a cover variant on the cover only", () => {
    const ok = SlideLookSchema.safeParse(formed("arcs"));
    expect(ok.success).toBe(true);
    const bad = SlideLookSchema.safeParse({ ...classic(), forms: { chart: { variant: "arcs" } } });
    expect(bad.success).toBe(false);
    const unknown = SlideLookSchema.safeParse({
      ...classic(),
      forms: { cover: { variant: "wavy" } },
    });
    expect(unknown.success).toBe(false);
  });

  it("lists the plan's sections by their catalogue names, else the pages' distinct labels, never an id", () => {
    const pages = (labels: string[], sections: (string | undefined)[] = []) =>
      labels.map((label, i) => ({ label, section: sections[i] }));
    const known = allSections().slice(0, 7);
    expect(known.length).toBe(7);
    const [a, b, c] = known;
    // All known: each section once, in order, by its name, whatever the labels.
    expect(deckContents(pages(["p", "q", "r", "s"], [a!.id, a!.id, b!.id, c!.id]), true)).toEqual([
      a!.name,
      b!.name,
      c!.name,
    ]);
    // Unknown ids: the labels, never the ids.
    expect(deckContents(pages(["Market", "Costs"], ["market-sizing", "cost-curve"]), true)).toEqual(
      ["Market", "Costs"]
    );
    // Mixed (one known, one unknown): the labels.
    expect(deckContents(pages(["Situation", "Retired"], [a!.id, "retired-id"]), true)).toEqual([
      "Situation",
      "Retired",
    ]);
    // A page with no section (a Sources page, a hand-added page) is skipped, not counted as unknown.
    expect(deckContents(pages(["p", "q", "Sources"], [a!.id, b!.id, undefined]), true)).toEqual([
      a!.name,
      b!.name,
    ]);
    // No page has a section: the labels.
    expect(deckContents(pages(["A", "B", "A", " "]), true)).toEqual(["A", "B"]);
    // One section is no contents: the labels; too few labels too: none.
    expect(deckContents(pages(["A", "B"], [a!.id, a!.id]), true)).toEqual(["A", "B"]);
    expect(deckContents(pages(["A"]), true)).toBeNull();
    expect(deckContents(pages(["1", "2", "3", "4", "5", "6", "7"]), true)).toBeNull();
    // Seven sections: too many; the labels then.
    const seven = known.map((s) => s.id);
    expect(deckContents(pages(["A", "B", "B", "A", "A", "B", "A"], seven), true)).toEqual([
      "A",
      "B",
    ]);
  });

  it("lists no section the planner did not name: a deck type that does not plan sections lists its labels (fix-charter-r5)", () => {
    const pages = (labels: string[], sections: string[]) =>
      labels.map((label, i) => ({ label, section: sections[i] }));
    const landscape = allSections().find((s) => s.id === "landscape")!;
    const [a] = allSections();
    // The churn deck's walk: a page adapted the ranked-bars example, whose first section is the landscape.
    const churn = pages(["Churn", "Cohorts", "Drivers"], [a!.id, a!.id, landscape.id]);
    expect(deckContents(churn, true)).toContain(landscape.name);
    expect(deckContents(churn, false)).toEqual(["Churn", "Cohorts", "Drivers"]);
    expect(deckContents(churn, false)).not.toContain(landscape.name);
  });
});

describe("the cover in a variant", () => {
  it("draws every part its variant places, over the variant's shapes, in the Style's run", () => {
    for (const v of SLIDE_COVERS.filter((x) => x !== "split")) {
      const deck = rebuildDeck(batteryWritten({ pages: 3 }), styleKit(v)).deck;
      const html = deck.slides[0]!.html;
      expect(html).toContain(`<section class="ss-slide ss-cover ss-cover-v-${v}`);
      expect(html).toContain('<h1 class="ss-title ss-cv-title');
      const g = COVER_GEOMETRY[v as keyof typeof COVER_GEOMETRY];
      if (g.parts.contents) expect(html).toContain('<ol class="ss-contents ss-cv-contents"><li>');
      // Nothing the variant has no place for.
      for (const p of COVER_PARTS) if (!g.parts[p]) expect(html).not.toContain(`ss-cv-${p}`);
      if (g.decor.some((d) => d.k === "circle")) expect(html).toContain("ss-circle ss-cv-d0");
    }
  });

  it("keeps the frame's classes off a written body, and the shape markup on it", () => {
    const deck = withShapes(styleKit("poster"));
    const html = deck.slides.find((s) => s.id === "s_shapes00")!.html;
    for (const k of [
      "ss-chevs",
      "ss-chev ss-on",
      "ss-rule2",
      "ss-ball ss-ball-3",
      "ss-boxed ss-accent",
    ])
      expect(html).toContain(k);
    expect(html).toContain("ss-hairgrid ss-hairgrid-3");
    expect(html).not.toMatch(/ss-cv-title|ss-cover-v-poster|ss-contents/);
  });
});

/**
 * A long cover title (120 characters: the fit bar the brief sets) and the shortest (one word). A title typed by hand on
 * the cover may run to COVER_TITLE_MAX (200) and then overflows; that predates the variants.
 */
const TITLE_120 =
  "Global grid-scale battery storage outlook 2025-2030: how interconnection queues, costs and policy shape the next decades";
const VARIANTS = SLIDE_COVERS.filter((x): x is CoverVariant => x !== "split");
const coverIn = (v: CoverVariant, title: string) =>
  rebuildDeck({ ...batteryWritten({ pages: 3 }), title }, styleKit(v)).deck;

describe("a cover's title fits its variant's box", () => {
  it("at 120 characters and at one word, in the .pptx drawn from the HTML", () => {
    // The fallback's own estimate (the placed path draws the renderer's measure, the screen's). The screen's own fit
    // is the Chromium check below: fit.ts sets a 68px title one line short of the browser, so it can't vouch for it.
    expect(TITLE_120).toHaveLength(120);
    for (const v of VARIANTS)
      for (const title of [TITLE_120, "Batteries"]) {
        const deck = coverIn(v, title);
        const pptx = coverTitleFit(deck.slides[0]!.html, deck.css)!;
        expect(pptx.need, `${v} at ${title.length}`).toBeLessThanOrEqual(pptx.box);
      }
  });

  it("sets a very long title a size smaller where its box needs it (poster), and keeps a hyphenated word whole", () => {
    const html = coverIn("poster", TITLE_120).slides[0]!.html;
    expect(html).toContain('class="ss-title ss-cv-title ss-long ss-xlong"');
    expect(html).toContain('<span class="ss-nb">grid-scale</span>');
    expect(coverIn("side", TITLE_120).slides[0]!.html).toContain(
      'class="ss-title ss-cv-title ss-long"'
    );
    const css = coverIn("poster", TITLE_120).css;
    expect(css).toContain(".ss-cover.ss-cover-v-poster>.ss-cv-title.ss-xlong{font-size:56px}");
  });
});

/**
 * The same against headless Chromium (fit.chromium.test.ts's method; SIMPLESLIDES_CHROMIUM=1, CHROMIUM_PATH or
 * Playwright's own build): each variant's title, at 120 characters and at one word, inside its box as the browser sets it.
 */
describe.runIf(process.env.SIMPLESLIDES_CHROMIUM === "1")("a cover's title in Chromium", () => {
  it("fits its variant's box at 120 characters and at one word", async () => {
    const { chromium } = await import("@playwright/test");
    const { simpleSlideDoc } = await import("@simplesurface/shared");
    const path = process.env.CHROMIUM_PATH ?? process.env.SIMPLESLIDES_CHROME;
    const browser = await chromium.launch(path ? { executablePath: path } : {});
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      for (const v of VARIANTS)
        for (const title of [TITLE_120, "Batteries"]) {
          const deck = coverIn(v, title);
          await page.setContent(simpleSlideDoc({ css: deck.css }, { html: deck.slides[0]!.html }));
          await page.evaluate("document.fonts.ready.then(() => true)");
          const h = (await page.evaluate(`(() => {
            const t = document.querySelector(".ss-cv-title");
            t.style.maxHeight = "none";
            t.style.height = "auto";
            return t.getBoundingClientRect().height;
          })()`)) as number;
          expect(h, `${v} at ${title.length}`).toBeLessThanOrEqual(
            COVER_GEOMETRY[v].parts.title!.h
          );
        }
    } finally {
      await browser.close();
    }
  }, 120_000);
});

describe("shapes in the words, typed by hand", () => {
  const HAND_BODY =
    `<p><span class="ss-ball ss-ball-2"></span> Leading ball words here.</p>` +
    `<p>Grants are <span class="ss-ball ss-ball-3"></span> good across the board.</p>` +
    `<table class="ss-table"><tr><th>Test</th><th>Germany</th></tr>` +
    `<tr><td>Grants</td><td><span class="ss-ball ss-ball-4"></span> Good</td></tr></table>` +
    `<ol class="ss-chevs"><li class="ss-chev">Summary</li><li class="ss-chev ss-on">Demand</li></ol>` +
    // Two cards, a set: a card alone is none, and code takes its icon out (review-1392).
    `<div class="ss-grid-2"><div class="ss-card"><p>Road <span class="ss-icon ss-icon-truck"></span> <span class="ss-ball ss-ball-1"></span> freight grew.</p></div>` +
    `<div class="ss-card"><p><span class="ss-icon ss-icon-ship"></span> Sea freight held.</p></div></div>`;
  const deck = rebuildDeck(
    batteryWritten({
      pages: 1,
      extra: [
        { id: "s_hand0000", env: { title: "Hand", label: "Hand", html: HAND_BODY }, sources: [] },
      ],
    }),
    styleKit("poster")
  ).deck;
  const slide = deck.slides.find((s) => s.id === "s_hand0000")!;
  const env = slide.env as { title: string; html: string };
  const count = (html: string, cls: string) => html.split(`class="${cls}`).length - 1;

  it("reads the same runs on the drawn page as on the written form, a sentence with a ball one run", () => {
    const drawn = runsOf(slide.html);
    const written = writtenRuns(
      parseDocument(env.title, { decodeEntities: true }),
      parseDocument(env.html, { decodeEntities: true })
    );
    expect(drawn.map((r) => r.was.join(""))).toEqual(written.map((r) => r.text));
    expect(drawn.map((r) => r.was.join(""))).toContainEqual("Grants are good across the board.");
    expect(drawn.map((r) => r.was.join(""))).toContainEqual("Road freight grew.");
    expect(drawn.map((r) => r.was)).toContainEqual([" Leading ball words here."]);
    expect(drawn.map((r) => r.was)).toContainEqual([" Good"]);
  });

  it("keeps every shape and icon when a word is typed into any run", () => {
    const runs = runsOf(slide.html);
    expect(runs.length).toBeGreaterThanOrEqual(8);
    for (const r of runs) {
      const now = [`${r.was[0]!.trimEnd()} typed`, ...r.was.slice(1)];
      const out = applyWords(deck, slide.id, [{ ...r, now }]);
      // Every run lands, the sentence with a mid-sentence ball and the one with a ball beside an icon too: the shared
      // list of inline non-word spans (SLIDE_RUN_SKIP_CLASSES) reads one space across each, on both forms.
      expect(out, r.was.join("|")).toHaveProperty("deck");
      if (!("deck" in out)) continue;
      const now1 = out.deck.slides.find((s) => s.id === slide.id)!.env as typeof env;
      expect(`${now1.title}${now1.html}`).toContain(" typed");
      expect(count(now1.html, "ss-ball ss-ball-"), r.was.join("|")).toBe(4);
      expect(count(now1.html, "ss-chev "), r.was.join("|")).toBe(1);
      expect(count(now1.html, 'ss-chev"'), r.was.join("|")).toBe(1);
      // The ball stays between the sentence's halves, and the icon and the ball beside it stay where they were.
      expect(now1.html).toMatch(/Grants are <span class="ss-ball ss-ball-3"><\/span> good across/);
      expect(now1.html).toMatch(
        /Road <span class="ss-icon ss-icon-truck"><\/span> <span class="ss-ball ss-ball-1"><\/span> freight grew/
      );
    }
  });

  it("lands a word typed mid-sentence, the ball kept between the halves", () => {
    const run = runsOf(slide.html).find(
      (r) => r.was.join("") === "Grants are good across the board."
    )!;
    const out = applyWords(deck, slide.id, [
      { ...run, now: ["Grants are very good across the board."] },
    ]);
    if (!("deck" in out)) throw new Error(`refused: ${out.refused}`);
    expect(out.deck.slides.find((s) => s.id === slide.id)!.env!.html).toContain(
      'Grants are very <span class="ss-ball ss-ball-3"></span> good across the board.'
    );
  });
});

describe("the renderer's shape items", () => {
  const page = (items: unknown[]) => ({
    ground: "rgb(255, 255, 255)",
    groundGradient: null,
    items,
  });
  const shape = {
    k: "shape",
    form: "ball",
    box: { x: 10, y: 10, w: 14, h: 14 },
    fill: "rgb(0, 100, 90)",
    line: { w: 1.5, color: "rgb(0, 100, 90)" },
    n: 3,
    cls: "ss-ball ss-ball-3",
  };

  it("reads a shape, and leaves out only a shape that is not what the renderer writes", () => {
    expect(readDrawnPage(page([shape]))?.items[0]).toEqual(shape);
    const bad = [
      { ...shape, form: "star" },
      { ...shape, fill: "red" },
      { ...shape, n: 9999 },
      // Each form's own count: a ball has four quarters, a grid at most twelve columns, a circle none.
      { ...shape, n: 5 },
      { ...shape, form: "grid", fill: null, n: 13 },
      { ...shape, form: "circle", n: 1 },
      { ...shape, line: { w: 1 } },
      { ...shape, box: { x: 10, y: 10, w: -5, h: 14 } },
    ];
    for (const b of bad) {
      // The page reads, without that item: the good shape beside it stays.
      const read = readDrawnPage(page([shape, b, shape]));
      expect(read, JSON.stringify(b)).not.toBeNull();
      expect(read!.items).toEqual([shape, shape]);
    }
    expect(
      readDrawnPage(page([{ ...shape, form: "chevron", line: null, n: 18 }]))?.items[0]
    ).toMatchObject({ n: 18 });
    // Every other kind still refuses the page.
    expect(readDrawnPage(page([shape, { k: "text", box: shape.box, lines: "x" }]))).toBeNull();
    expect(readDrawnPage(page([shape, { k: "chart", id: 5, box: shape.box }]))).toBeNull();
    expect(readDrawnPage(page([shape, { k: "box", box: shape.box, fill: "red" }]))).toBeNull();
  });
});

describe("every shape is a native shape in the .pptx", () => {
  const sh = (form: LayoutShape["form"], n: number, x: number): LayoutShape => ({
    k: "shape",
    form,
    box: { x, y: 100, w: form === "grid" ? 300 : 40, h: 40 },
    fill: form === "grid" ? null : "rgb(31, 154, 144)",
    line: form === "ball" || form === "grid" ? { w: 1.5, color: "rgb(31, 154, 144)" } : null,
    n,
    cls: "",
  });

  it("on the placed path: ball (ring and pie, or a full disc), chevron, pentagon, circle, grid lines", async () => {
    const deck = withShapes(styleKit("arcs"));
    const items = [
      sh("ball", 0, 0),
      sh("ball", 2, 50),
      sh("ball", 4, 100),
      sh("chevron", 18, 150),
      sh("pentagon", 18, 200),
      sh("circle", 0, 250),
      sh("grid", 3, 300),
    ];
    const layouts: DrawnPage[] = deck.slides.map((_, i) => ({
      ground: "rgb(255, 255, 255)",
      groundGradient: null,
      cover: i === 0,
      dark: false,
      items: i === 1 ? items : [],
    }));
    const pptx = await deckPptx(deck, {
      kit: styleKit("arcs"),
      layout: async () => layouts,
      render: async () => null,
      measure: async () => null,
    });
    const g = geometry(pptx);
    expect(g.pictures).toBe(0);
    const count = (p: string) => g.prst.filter((x) => x === p).length;
    // Three rings, the ½ ball's pie, the full ball's disc and the circle.
    expect(count("ellipse")).toBe(5);
    expect(count("pie")).toBe(1);
    expect(count("chevron")).toBe(1);
    expect(count("homePlate")).toBe(1);
    expect(count("line")).toBe(4);
    // The point's depth is the preset's adjustment, as the page draws it.
    const files = unzipSync(new Uint8Array(pptx));
    const xml = strFromU8(files["ppt/slides/slide2.xml"]!);
    const adj = Number(/prst="chevron"><a:avLst><a:gd name="adj" fmla="val (\d+)"/.exec(xml)?.[1]);
    expect(adj).toBeCloseTo(45000, -2);
  });

  it("a page carrying an icon (W2-B) and shapes reads whole and draws both on the placed path", async () => {
    const deck = withShapes(styleKit("arcs"));
    const icon = {
      k: "icon",
      name: "truck",
      box: { x: 400, y: 100, w: 28, h: 28 },
      color: "rgb(17, 17, 17)",
      stroke: 1.75,
    };
    const raw = {
      ground: "rgb(255, 255, 255)",
      groundGradient: null,
      // A ball beside an icon, as the renderer writes them, with an icon and a shape it cannot read: each is left out alone.
      items: [
        sh("ball", 2, 360),
        icon,
        sh("chevron", 18, 450),
        { ...icon, color: "red" },
        { ...sh("ball", 2, 0), n: 9 },
      ],
    };
    const read = readDrawnPage(raw);
    expect(read?.items.map((x) => x.k)).toEqual(["shape", "icon", "shape"]);
    const layouts: DrawnPage[] = deck.slides.map((_, i) => ({
      ground: "rgb(255, 255, 255)",
      groundGradient: null,
      cover: i === 0,
      dark: false,
      items: i === 1 ? read!.items : [],
    }));
    const pptx = await deckPptx(deck, {
      kit: styleKit("arcs"),
      layout: async () => layouts,
      render: async () => null,
      measure: async () => null,
    });
    const g = geometry(pptx);
    expect(g.pictures).toBe(1);
    expect(g.prst.filter((x) => x === "pie")).toHaveLength(1);
    expect(g.prst.filter((x) => x === "chevron")).toHaveLength(1);
  });

  it("laid out from the page's HTML (no renderer): the body's shapes and the cover's", async () => {
    const deck = withShapes(styleKit("arcs"));
    const pptx = await deckPptx(deck, {
      kit: styleKit("arcs"),
      layout: async () => null,
      render: async () => null,
      measure: async () => null,
    });
    const g = geometry(pptx);
    expect(g.pictures).toBe(0);
    for (const p of ["homePlate", "chevron", "pie", "ellipse", "line"]) expect(g.prst).toContain(p);
    // The arcs cover's four circles, the ¾ ball's ring (its pie is a pie), the full ball's ring and disc, the circle's disc.
    expect(g.prst.filter((x) => x === "ellipse").length).toBe(4 + 1 + 2 + 1);
  });

  it("a Classic deck's .pptx draws no new shape, even where its page carries the shape markup", async () => {
    // Classic's stylesheet draws no shape (no --ss-shape): the .pptx laid out from the HTML reads the classes as the
    // screen does, as nothing.
    const deck = withShapes(KIT);
    expect(deck.css).not.toContain("--ss-shape");
    expect(deck.slides.find((s) => s.id === "s_shapes00")!.html).toContain("ss-ball ss-ball-3");
    const g = geometry(
      await deckPptx(deck, {
        kit: KIT,
        layout: async () => null,
        render: async () => null,
        measure: async () => null,
      })
    );
    for (const p of ["pie", "chevron", "homePlate", "ellipse", "arc"])
      expect(g.prst).not.toContain(p);
    // Byte for byte: the shape classes are read as nothing (the boxed panel, grid and double rule draw as rects and
    // lines, which the geometry list alone can't tell apart).
    const bare = (d: SimpleDeck): SimpleDeck => ({
      ...d,
      slides: d.slides.map((s) => ({
        ...s,
        html: s.html.replace(
          /ss-(ball(-\d)?|circle|chevs?|on|rule2|boxed(-head)?|hairgrid(-\d+)?)\b/g,
          "ss-x"
        ),
      })),
    });
    const opts = {
      kit: KIT,
      layout: async () => null,
      render: async () => null,
      measure: async () => null,
    };
    const slideXml = (b: Buffer) =>
      Object.entries(unzipSync(new Uint8Array(b)))
        .filter(([f]) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
        .map(([, x]) => strFromU8(x))
        .join("");
    expect(slideXml(await deckPptx(deck, opts))).toBe(slideXml(await deckPptx(bare(deck), opts)));
  });
});

it("withKitLook draws the cover in the kit's Style", () => {
  const html = withKitLook(styleKit("side"), () =>
    coverPage({
      variant: "side",
      title: "T",
      subtitleHtml: null,
      kicker: "K",
      date: "D",
      source: "",
    })
  );
  expect(html).toContain("ss-cover-v-side");
  // Not the split cover's column, whose rules (and a template Style's kit CSS) style `.ss-cover-side`.
  expect(html).not.toMatch(/ss-cover-side\b/);
});
